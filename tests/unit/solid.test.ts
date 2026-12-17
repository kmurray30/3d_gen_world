/**
 * Solid things are solid (docs/universal-rules.md row 12; figure/solid.ts; "the microwave is hollow"). The sweep
 * runs the solidity audit (solid-audit.ts) over every word in the demo and the code-drawn catalog and over every
 * building kind:
 *
 * - no part of a figure is a plane with no thickness;
 * - the spot of every container's `inside` socket is open space with a floor under it and walls round it, and
 *   with its openers open it can be seen into (the microwave opens onto a lined cavity, not a flat face);
 * - every building's rooms have a floor, walls, and a plaster ceiling at the storey's top (an upper storey has a
 *   floor and a stair up to it).
 *
 * What the audit still finds is listed below with why; the lists only shrink.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { auditBuilding, auditFigure, buildingCases, type Finding } from './solid-audit';
import { demoWords } from '../../src/shared/demo-world';
import { figureFor, figureKeys } from '../../src/shared/figure/items';
import { hollowContainers, placeParts, socketPoint, solidField } from '../../src/shared/figure/solid';
import { m } from '../../src/shared/figure/dsl';
import { generate } from '../../src/shared/structure/index';

const key = (f: Finding) => `${f.word} | ${f.check} | ${f.detail}`;

/**
 * Seats inside a vehicle's body drawn as one loft (a car, a van, a plane's fuselage): the loft is a smooth solid
 * the renderers draw closed, so a cabin needs a hollow loft in every look (cel, toy, origami); until then the
 * sitter's legs are hidden in the body, as from outside. And a few containers whose interior is a round or domed
 * solid (a tent, a bathtub's loft, a pot's ball) for the same reason.
 */
const LOFT_CABINS = new Set([
  'airplane', 'backhoe', 'batmobile (regular)', 'biplane', 'blimp', 'bomber (plane)', 'cab', 'car', 'clown car', 'crane (vehicle)', 'flying car', 'helicopter', 'hot tub',
  'ice cream truck', 'limo', 'minivan', 'motor home', 'moving truck', 'pirate ship', 'police car', 'race car', 'rescue helicopter', 'rope swing', 'semi trailer', 'sports car',
  'station wagon', 'steamboat', 'street sweeper', 'suv', 'swat van', 'tennis court', 'train', 'van', 'vintage car', 'whirlpool', 'wrecking ball',
  'leprechaun', 'hole', 'bathtub', 'guitar case', 'pizza oven', 'tent', 'trailer', 'treasure',
]);

/** Containers that are open by design or have an inner panel the eye stops at, each with why. */
const KNOWN = new Set([
  // open by design: a playpen's bars, a sardine tin rolled open, a wagon's bed, a stable's stall, a train car's doors
  'playpen | interior', 'sardine can | interior', 'wagon (traditional) | interior', 'stable | interior', 'train car | interior',
  // an inner tray, liner or ice sheet just under the lid, which the eye stops at (it is there in the real thing)
  'cooler | sealed', 'ice machine | sealed', 'ottoman | sealed', 'electric mixer | sealed',
  // a wrapped gift: closed, its lid is not a part that opens
  'gift | sealed',
]);

function sweep(words: string[]): Finding[] {
  const out: Finding[] = [];
  for (const w of words) {
    const f = figureFor(w);
    if (f) out.push(...auditFigure(w, f));
  }
  return out;
}

describe('solid things are solid', () => {
  it('the microwave opens onto a lined cavity, and what is put in sits on its floor', () => {
    const f = figureFor('microwave')!;
    const s = f.sockets!.find((x) => x.kind === 'inside')!;
    const at = socketPoint(f, s);
    const field = solidField(placeParts(f));
    // the spot is open space, with the cavity's floor just under it and walls a hand's width round it
    expect(field([at[0], at[1] + 0.01, at[2]])).toBeGreaterThan(0);
    expect(auditFigure('microwave', f)).toEqual([]);
    // the inside is lined in a darker shade of the case
    const body = f.parts.find((p) => p.name === 'box0')!;
    const lining = f.parts.filter((p) => p.name.startsWith('box0~in'));
    expect(lining.length).toBe(5);
    const lum = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
    for (const p of lining) expect(lum(p.color)).toBeLessThan(lum(body.color) * 0.7);
    // the turntable stands on the floor (not sunk in it) and the socket rides it
    const tt = placeParts(f).find((q) => q.part.name === 'turntable')!;
    const floorTop = Math.max(...placeParts(f).filter((q) => q.part.name.startsWith('box0~iny-')).map((q) => q.o[1] + q.part.size[1] / 2));
    expect(tt.o[1] - tt.part.size[1] / 2).toBeGreaterThanOrEqual(floorTop - 1e-6);
  });

  it('a generic block with a door and an inside socket gets a cavity; a closed block with a seat on it does not', () => {
    // (every figure the game draws passes through it: getFigure for the catalog, buildModel for generated ones)
    const box = hollowContainers(m('test cupboard', { edge: 'sharp' })
      .box([0.8, 0.9, 0.5], [0, 0.45, 0], { color: '#a0a0a0' })
      .box([0.7, 0.8, 0.03], [0, 0.45, 0.265], { name: 'door', pivot: [-0.35, 0.45, 0.265], mover: { kind: 'swing', axis: 'y', amount: -100 } })
      .socket('inside', [0, 0.45, 0], 'inside')
      .done());
    expect(auditFigure('test cupboard', box)).toEqual([]);
    const stool = hollowContainers(m('test stool', { edge: 'sharp' }).box([0.4, 0.45, 0.4], [0, 0.225, 0]).socket('seat', [0, 0.45, 0], 'seat').done());
    expect(stool.parts.length).toBe(1);
  });

  it('a rod between two points that coincide is a stub, not a flat disc', () => {
    const f = m('test rod').stick([0, 1, 0], [0, 1, 1e-17], 0.02, 'red').done();
    expect(Math.min(...f.parts[0].size)).toBeGreaterThanOrEqual(1e-3);
  });

  it('every word in the demo is solid, its containers lined cavities', () => {
    const left = sweep(demoWords()).filter((f) => !LOFT_CABINS.has(f.word) && !KNOWN.has(`${f.word} | ${f.check}`));
    expect(left.map(key)).toEqual([]);
  });

  it('every figure in the catalog is solid, its containers lined cavities (only the listed exceptions remain)', () => {
    const found = sweep(figureKeys());
    const left = found.filter((f) => !(LOFT_CABINS.has(f.word) && f.check === 'buried') && !KNOWN.has(`${f.word} | ${f.check}`));
    expect(left.map(key)).toEqual([]);
    // the exception lists only shrink: each entry still has a finding
    const still = new Set(found.map((f) => f.word));
    expect([...LOFT_CABINS].filter((w) => !still.has(w))).toEqual([]);
    expect([...KNOWN].filter((k) => !found.some((f) => `${f.word} | ${f.check}` === k))).toEqual([]);
  }, 120_000);

  it('every building kind has rooms: a floor, walls all round and a ceiling at each storey', () => {
    const found = buildingCases().flatMap((c) => auditBuilding(c.name, c.s, c.rooms));
    expect(found.map(key)).toEqual([]);
  });

  it('a two-storey house has a floor upstairs, a stair up to it through a hole, and a plaster ceiling', () => {
    const s = generate('house', { w: 7, d: 6, stories: 2, roof: 'gable' }, 1, () => null)!;
    expect(s.parts.some((p) => p.t === 'stairs')).toBe(true);
    expect(s.parts.filter((p) => p.t === 'box' && p.mat === 'plaster').length).toBeGreaterThanOrEqual(2);
  });
});
