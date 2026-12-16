import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { getFigure } from '../../src/shared/figure/items';
import { anchorByName, anchorRest, anchorsOf, checkContract, fitsAnchor } from '../../src/shared/figure/anchors';
import { figureProps, propsOf } from '../../src/shared/props/figureProps';
import { PropsOverrideSchema, PropsSchema } from '../../src/shared/props/schema';
import { openingRot, principalExtents, resolveFigureWord, rotPlacement, unitKey, unitLabel } from '../../src/shared/props/units';
import { Engine, resolveFromFigure } from '../../src/shared/engine/index';
import { digest } from '../../src/shared/engine/digest';
import { Vocab } from '../../src/server/vocab';
import { generate } from '../../src/shared/structure/index';
import { thingProps } from '../../src/shared/structure/anchors';
import type { Entity, Vec3, World } from '../../src/shared/types';

const fig = (w: string) => getFigure(w)!;
const near = (a: readonly number[], b: readonly number[], d = 3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], d));

function thing(id: string, word: string, pos: Vec3): Entity {
  const f = getFigure(word)!;
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind: 'object', solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0 };
}
function world(...entities: Entity[]): Engine {
  const w: World = { slug: 't', rev: 1, player: { pos: [0, 0, 9], yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: 3 };
  const e = new Engine(w);
  e.idle.enabled = false;
  return e;
}

describe('props (design 2.1, 2.2)', () => {
  it("the toaster's props are design 2.1's: metal, electric, conductive, holdable, small, heating its slots while its slider is down", () => {
    const p = figureProps('toaster')!;
    expect(p.mat).toBe('metal');
    expect([...p.flags].sort()).toEqual(['conductive', 'electric', 'holdable']);
    expect(p.size).toBe('small');
    expect(p.emits).toEqual([{ event: 'heat', at: '@slot', when: '@slider', temp: 250, power: 1 }]);
    expect(p.mass).toBeGreaterThan(0);
    expect(PropsSchema.safeParse(p).success).toBe(true);
  });

  it("propsOf('cheese#slice') is the cheese's material, flags and becomes with the slice's own size class and mass", () => {
    const cheese = propsOf('cheese')!;
    const slice = propsOf('cheese#slice')!;
    expect(cheese.unit).toBe('slice');
    expect(slice.mat).toBe(cheese.mat);
    expect(slice.flags).toEqual(expect.arrayContaining(['meltable', 'edible', 'holdable']));
    expect(slice.becomes).toEqual(cheese.becomes);
    expect(slice.size).toBe('small');
    expect(slice.unit).toBeUndefined();
    expect(slice.mass!).toBeLessThan(cheese.mass! / 4);
    // a harness variant's props are its word's
    expect(propsOf('toaster~mirror')).toEqual(figureProps('toaster'));
  });

  it('every batch entry and hand edit parses, every set word has props, and the set passes its class contracts with them', () => {
    const gen = JSON.parse(readFileSync(new URL('../../src/shared/props/props.gen.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    const over = JSON.parse(readFileSync(new URL('../../src/shared/props/props.overrides.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    for (const [w, v] of Object.entries(gen)) expect(PropsSchema.safeParse(v).success, w).toBe(true);
    for (const [w, v] of Object.entries(over)) expect(PropsOverrideSchema.safeParse(v).success, w).toBe(true);
    const set = JSON.parse(readFileSync(new URL('../../scripts/mvp-set.json', import.meta.url), 'utf8')) as Array<{ word: string; structure?: unknown }>;
    for (const { word, structure } of set) {
      expect(figureProps(word), word).not.toBeNull();
      if (!structure) expect(checkContract(fig(word)).missing, word).toEqual([]);
    }
  });

  it('structures have props from their parts: a typed house burns, a typed well is stone', () => {
    const house = generate('house', { w: 6, d: 5 }, 3, () => null)!;
    expect(thingProps(house).flags).toContain('flammable');
    expect(thingProps(generate('well', {}, 7, () => null)!).mat).toBe('stone');
  });
});

describe('anchors from props', () => {
  it("a bucket's top is its rim, not its bail; a cup has a rim at (0, 0.1, 0) and a handle grip at (0.057, 0.05, 0)", () => {
    const bucket = fig('bucket');
    expect(anchorByName(bucket, 'top')!.on).toBe('cyl0');
    expect(anchorByName(bucket, 'mouth')!.type).toBe('mouth');
    const cup = fig('cup');
    near(anchorRest(cup, anchorByName(cup, 'mouth')!), [0, 0.1, 0]);
    const grip = anchorsOf(cup).list.find((a) => a.type === 'grip' && a.kind === 'handle')!;
    near(anchorRest(cup, grip), [0.057, 0.05, 0]);
  });

  it("the horse's back is a seat; the rock's top is one; the pool table's rim is not", () => {
    expect(anchorsOf(fig('horse')).list.some((a) => a.type === 'seat' && a.kind === 'torso')).toBe(true);
    expect(anchorsOf(fig('rock')).list.some((a) => a.type === 'seat')).toBe(true);
    expect(anchorsOf(fig('pool table')).list.some((a) => a.type === 'seat')).toBe(false);
  });
});

describe('units (design 2.7)', () => {
  it('fits measure the principal box: the paper sheet is 0.210 x 0.006 x 0.297, and a watermelon slice does not fit the toaster slot', () => {
    near(principalExtents(fig('paper#sheet')), [0.21, 0.006, 0.297]);
    near(principalExtents(fig('smart phone#phone')), [0.08, 0.154, 0.011]);
    near(principalExtents(fig('cheese#slice')), [0.012, 0.11, 0.12]);
    near(principalExtents(fig('watermelon#slice')), [0.19, 0.11, 0.037]);
    expect(principalExtents(fig('toast'))[2]).toBeCloseTo(0.02, 3);
    const slot = anchorByName(fig('toaster'), 'slot')!;
    expect(slot.ext![0]).toBeCloseTo(0.032, 3);
    expect(fitsAnchor(slot, principalExtents(fig('watermelon#slice')))).toBe(false);
    for (const w of ['slice of bread', 'paper#sheet', 'cheese#slice', 'smart phone#phone']) expect(fitsAnchor(slot, principalExtents(fig(w))), w).toBe(true);
    // the sheet's world box (turned 8 degrees) is wider than it is
    const box = [fig('paper#sheet').halfW * 2, fig('paper#sheet').halfD * 2];
    expect(Math.max(...box)).toBeGreaterThan(0.31);
  });

  it('a sheet of paper attached at a toaster slot goes in on edge (Entity.rot), sinks by its turned height, and lies flat again when taken out', () => {
    const e = world(thing('t', 'toaster', [0, 0, 0]), thing('p', 'paper#sheet', [1, 0, 0]));
    const before = digest(e.world);
    expect(e.world.attach('p', 't', '@slot')).toBe(true);
    const p = e.world.get('p')!;
    expect(p.rot).toEqual([90, -8, 0]);
    expect(digest(e.world)).not.toBe(before);
    // thinnest across the slot (z), middle along it (x), longest down: the turned box is 0.006 x 0.297 x 0.210
    const turn = rotPlacement(fig('paper#sheet'), p.rot!);
    expect(turn.height).toBeCloseTo(0.297, 3);
    const slot = anchorByName(fig('toaster'), 'slot')!;
    const at = anchorRest(fig('toaster'), slot);
    expect(e.world.worldPos(p)[1]).toBeCloseTo(at[1] - Math.min(0.6 * 0.297, 0.9 * slot.ext![2]), 3);
    // the slice of bread stands in the slot as it is drawn
    const b = world(thing('t', 'toaster', [0, 0, 0]), thing('b', 'slice of bread', [1, 0, 0]));
    b.world.attach('b', 't', '@slot');
    expect(b.world.get('b')!.rot).toBeUndefined();
    e.world.detach('p');
    expect(p.rot).toBeUndefined();
    expect(p.parent).toBeUndefined();
    expect(openingRot(fig('paper#sheet'), 1, fig('toaster'), 1, anchorByName(fig('toaster'), 'top')!)).toBeUndefined();
  });

  it('words resolve in one order: the exact figure key, the unit rung, then the vocabulary', () => {
    expect(unitKey('slice of cheese')).toBe('cheese#slice');
    expect(unitKey('a slice of cheese')).toBe('cheese#slice');
    expect(unitKey('cheese slice')).toBe('cheese#slice');
    expect(unitKey('piece of paper')).toBe('paper#sheet');
    expect(unitKey('sheet of paper')).toBe('paper#sheet');
    expect(unitKey('slice of toaster')).toBeNull();
    expect(unitLabel('cheese#slice')).toBe('slice of cheese');
    // the engine: "slice of bread" is a figure of its own, not the bread's slice
    expect(resolveFromFigure('slice of bread')!.word).toBe('slice of bread');
    expect(resolveFromFigure('slice of cheese')!.word).toBe('cheese#slice');
    expect(resolveFigureWord('cheese slice')!.heightM).toBeCloseTo(fig('cheese#slice').heightM, 6);
    // the server: the same order, before its own rungs (which turned "slice of cheese" into the whole wedge)
    const w = (hm: number) => ({ f: 'x.webp', w: 512, h: 512, t: 'object' as const, hm, solid: true, huge: false, tags: [] });
    const vocab = new Vocab({ version: 't', counts: { words: 0, withSprite: 0, aliases: 0 }, words: { cheese: w(0.1), bread: w(0.1), paper: w(0.01) }, aliases: {}, overrides: {} });
    expect(vocab.resolveWordHow('slice of cheese')).toEqual({ word: 'cheese#slice', how: 'unit' });
    expect(vocab.resolveWordHow('cheese slice')).toEqual({ word: 'cheese#slice', how: 'unit' });
    expect(vocab.resolveWordHow('a piece of paper')).toEqual({ word: 'paper#sheet', how: 'unit' });
    expect(vocab.resolveWordHow('slice of bread')).toEqual({ word: 'slice of bread', how: 'exact' });
    expect(vocab.resolveWordHow('cheese')).toEqual({ word: 'cheese', how: 'exact' });
    const res = vocab.resolve('slice of cheese');
    expect(res.word).toBe('cheese#slice');
    expect(res.placeholder).toBe(false);
    expect(res.heightM).toBeCloseTo(fig('cheese#slice').heightM, 6);
  });
});
