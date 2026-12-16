/**
 * Generated models (design §4.6): the schema round trip, deterministic builds, and the checks that turn a bad
 * model back with a report the repair turn can act on.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { buildModel, checkModel, compileModel, mendModel, modelHash, ModelSchema, parseModel, type Model } from '../../src/shared/figure/model';
import { figureFor } from '../../src/shared/figure/items';
import { propsOf } from '../../src/shared/props/figureProps';
import { checkContract, anchorsOf } from '../../src/shared/figure/anchors';
import { mockModel } from '../../src/server/llm/mock-scripts';
import { EXAMPLE_MODEL, modelSystem, readModelAnswer } from '../../src/server/llm/model-prompt';
import { offerChecks } from '../../src/server/gen/model-lab';

const segway = () => parseModel(mockModel('segway'));
const jackalope = () => parseModel(mockModel('jackalope'));
const withPart = (m: Model, name: string, patch: Record<string, unknown>): Model => ({ ...m, parts: m.parts.map((p) => (p.name === name ? { ...p, ...patch } : p)) }) as Model;

describe('ModelSchema and compileModel', () => {
  it('round-trips through JSON and builds the same figure twice', () => {
    for (const m of [segway(), jackalope(), parseModel(EXAMPLE_MODEL)]) {
      const again = ModelSchema.parse(JSON.parse(JSON.stringify(m)));
      expect(again).toEqual(m);
      expect(modelHash(again)).toBe(modelHash(m));
      expect(JSON.stringify(buildModel(again))).toBe(JSON.stringify(buildModel(m)));
    }
  });

  it('compiles deterministically: the same hash and the same anchors every time, registered under its word', () => {
    const a = compileModel(segway());
    const b = compileModel(segway());
    expect(b.hash).toBe(a.hash);
    expect(b.anchors.hash).toBe(a.anchors.hash);
    expect(b.anchors.list).toEqual(a.anchors.list);
    expect(figureFor('a segway')).toBe(b.fig);
    // props come with it: a rideable electric thing, its size class from its shape
    expect(propsOf('segway')).toMatchObject({ mat: 'metal', flags: ['conductive', 'rideable', 'electric'], size: 'medium' });
    expect(checkContract(b.fig).missing).toEqual([]);
    expect(checkContract(b.fig).classes).toContain('vehicle');
  });

  it('builds the segway as a deck between two spinning wheels with a handlebar column, at its stated height', () => {
    const { fig, anchors } = compileModel(segway());
    expect(fig.rig).toBe('prop');
    expect(fig.heightM).toBeCloseTo(1.18, 2);
    const wheels = fig.parts.filter((p) => p.mover?.kind === 'spin');
    expect(wheels.map((p) => p.name).sort()).toEqual(['wheelL', 'wheelR']);
    const names = anchors.list.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['base', 'top', 'stand', 'wheelL', 'wheelR', 'grip', 'light']));
    expect(anchors.list.find((a) => a.type === 'wheel')!.m?.r).toBeCloseTo(0.24, 2);
  });

  it('builds a creature with its kit and the model parts as extras on kit joints', () => {
    const { fig, anchors } = compileModel(jackalope());
    expect(fig.rig).toBe('quad');
    expect(fig.parts.find((p) => p.name === 'antlerL')?.parent).toBe('head');
    expect(fig.parts.some((p) => p.name === 'legFL')).toBe(true);
    expect(anchors.list.filter((a) => a.type === 'foot')).toHaveLength(4);
    expect(checkContract(fig, anchorsOf(fig)).missing).toEqual([]);
    expect(fig.heightM / 0.5).toBeGreaterThan(0.6);
  });

  it('a biped model is the person kit at its height', () => {
    const m = parseModel({ v: 1, word: 'lumberjack', h: 1.8, rig: 'biped', kit: { shirt: 'red', beard: 'brown', hairStyle: 'short' }, parts: [{ name: 'cap', shape: 'cyl', size: [0.13, 0.06, 0.13], at: [0, 0.99, 0], parent: 'head', color: 'red', kind: 'hat' }], props: { mat: 'flesh', flags: ['alive'] } });
    const r = checkModel(m);
    expect(r.problems).toEqual([]);
    expect(r.fig!.rig).toBe('biped');
    expect(r.anchors!.list.map((a) => a.name)).toEqual(expect.arrayContaining(['handL', 'handR', 'brow', 'chin', 'mouth']));
  });

  it('passes the mock models, and the prompt example, through every check', () => {
    for (const m of [segway(), jackalope(), parseModel(EXAMPLE_MODEL)]) {
      const r = checkModel(m);
      expect(r.problems, m.word).toEqual([]);
      expect(offerChecks(m, r.fig!).problems, m.word).toEqual([]);
    }
    // the segway is ridden and the chest opened and sat on, in the engine
    expect(offerChecks(segway(), buildModel(segway())).verbs).toContain('ride');
    expect(offerChecks(parseModel(EXAMPLE_MODEL), buildModel(parseModel(EXAMPLE_MODEL))).verbs).toEqual(expect.arrayContaining(['open', 'sit']));
    expect(modelSystem()).toContain(JSON.stringify(EXAMPLE_MODEL));
  });
});

describe('the checks reject bad models with a report', () => {
  it('a part that floats free of its parent', () => {
    const r = checkModel(withPart(segway(), 'column', { at: [0, 0.7, 0.04] }));
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/connected: part "column" is 0\.\d+ h from its parent "deck"/);
  });

  it('a part with no parent that touches nothing', () => {
    const m = segway();
    const r = checkModel({ ...m, parts: [...m.parts, { name: 'balloon', shape: 'ball', size: [0.1, 0.1, 0.1], at: [0, 0.6, 0.8], color: 'red' }] });
    expect(r.problems.join('\n')).toContain('connected: part "balloon" floats free');
  });

  it('a swing whose pivot is not on an edge of its part', () => {
    const chest = parseModel(EXAMPLE_MODEL);
    const r = checkModel(withPart(chest, 'lid', { pivot: undefined }));
    expect(r.problems.join('\n')).toMatch(/pivot: part "lid" swings about x at \[0, 0\.85, 0\] h, which is not on an edge/);
    expect(checkModel(chest).ok).toBe(true);
  });

  it('a model much shorter or taller than it says', () => {
    const m = segway();
    const short = { ...m, parts: m.parts.map((p) => ({ ...p, at: p.at.map((v) => v * 0.4), size: p.size.map((v) => v * 0.4) })) };
    expect(checkModel(short).problems.join('\n')).toMatch(/height: the parts reach 0\.39 h/);
    const tall = { ...m, parts: m.parts.map((p) => ({ ...p, at: p.at.map((v) => v * 2.05), size: p.size.map((v) => v * 2.05) })) };
    expect(checkModel(tall).problems.join('\n')).toMatch(/height: the parts reach 2\.0\d h/);
  });

  it('a class contract it misses: a vehicle with nothing to stand or sit on', () => {
    const r = checkModel(withPart(segway(), 'deck', { kind: 'base' }));
    expect(r.problems.join('\n')).toContain('contract: a vehicle needs a seat or a stand: give the part a rider stands on kind "stand"');
  });

  it('a declared anchor far from its host, a missing parent, a duplicate name, a schema slip', () => {
    const chest = parseModel(EXAMPLE_MODEL);
    expect(checkModel({ ...chest, anchors: [{ type: 'inside', on: 'clasp', at: [0, 0.1, -0.6] }] }).problems.join('\n')).toMatch(/anchor: anchors\[0\] \(inside\) .* host sizes from "clasp" \(at most 0\.25\)/);
    expect(checkModel(withPart(chest, 'clasp', { parent: 'handle' })).problems[0]).toContain('its parent "handle" is not a part named before it');
    expect(checkModel(withPart(chest, 'band', { name: 'body' })).problems[0]).toContain('two parts have that name');
    const slip = checkModel({ ...chest, parts: [{ ...chest.parts[0], size: [1, 1] }] });
    expect(slip.ok).toBe(false);
    expect(slip.problems[0]).toMatch(/^schema: parts\.0\.size/);
    expect(checkModel({ ...chest, parts: Array.from({ length: 41 }, () => chest.parts[0]) }).problems[0]).toMatch(/schema: parts/);
    // a creature's extras cannot reuse a kit joint's name
    const j = jackalope();
    expect(checkModel({ ...j, parts: [{ ...j.parts[0], name: 'head' }] }).problems[0]).toContain('the kit body already has a part of that name');
  });

  it('reads loose answers: a wrapper object, the word as asked, colour names with spaces', () => {
    const r = readModelAnswer(JSON.stringify({ model: { ...EXAMPLE_MODEL, word: 'Treasure Chest!', parts: [{ ...EXAMPLE_MODEL.parts[0], color: 'Dark Wood' }] } }), 'a treasure chest');
    expect(r.error).toBeUndefined();
    const m = ModelSchema.parse(r.raw);
    expect(m.word).toBe('treasure chest');
    expect(m.parts[0].color).toBe('darkwood');
    expect(readModelAnswer('{"error": "no idea"}', 'x').error).toBe('no idea');
  });
});

describe('part kinds a real model strays into', () => {
  it('a near word maps to its kind, and any other is dropped rather than failing the model', () => {
    const seg = structuredClone(mockModel('segway')) as { parts: Array<Record<string, unknown>> };
    const kinds: Record<string, string> = { deck: 'platform', column: 'pole', bar: 'Handlebar', hubL: 'axle', wheelL: 'tire', light: 'headlight', hubR: 'gizmo' };
    for (const p of seg.parts) if (kinds[p.name as string]) p.kind = kinds[p.name as string];
    const parsed = ModelSchema.safeParse(seg);
    expect(parsed.success).toBe(true);
    const by = new Map(parsed.data!.parts.map((p) => [p.name, p.kind]));
    expect(by.get('deck')).toBe('stand');
    expect(by.get('column')).toBe('post');
    expect(by.get('bar')).toBe('handle');
    expect(by.get('hubL')).toBe('deco');
    expect(by.get('wheelL')).toBe('wheel');
    expect(by.get('light')).toBe('lamp');
    expect(by.get('hubR')).toBeUndefined();
    expect(checkModel(seg).ok).toBe(true);
  });
});

describe('mending what the answer cannot know', () => {
  it('antlers floating above a kit head are slid down onto it, with their tines; the body is left alone', () => {
    const jack = structuredClone(mockModel('jackalope')) as { parts: Array<{ name: string; at: number[] }> };
    for (const p of jack.parts) p.at = [p.at[0], p.at[1] + 0.25, p.at[2]];
    expect(checkModel(jack).ok).toBe(false);
    const mended = mendModel(jack) as typeof jack;
    expect(checkModel(mended).problems).toEqual([]);
    const at = (m: typeof jack, n: string) => m.parts.find((p) => p.name === n)!.at;
    // the tine kept its place on its antler
    expect(at(mended, 'tineL')[1] - at(mended, 'antlerL')[1]).toBeCloseTo(at(jack, 'tineL')[1] - at(jack, 'antlerL')[1], 6);
    // a model with nothing floating comes back as it was
    expect(mendModel(mockModel('segway'))).toEqual(mockModel('segway'));
  });

  it('a model whose parts stand well over its h is the right shape at the wrong size: h is set to its top', () => {
    const tall = structuredClone(mockModel('jackalope')) as { h: number; parts: Array<{ name: string; size: number[]; at: number[] }> };
    // antlers three times as long take its top well past 1.4 h
    for (const p of tall.parts) if (p.name.startsWith('antler')) {
      p.size = [p.size[0], p.size[1] * 3, p.size[2]];
      p.at = [p.at[0], p.at[1] + p.size[1] / 3, p.at[2]];
    }
    // its top is 1.7 h: within what the check takes, but 70% over the size it was meant to be
    const before = buildModel(ModelSchema.parse(tall)).heightM;
    expect(before / tall.h).toBeGreaterThan(1.5);
    const mended = mendModel(tall) as typeof tall;
    expect(mended.h).toBeLessThan(tall.h);
    expect(buildModel(ModelSchema.parse(mended)).heightM).toBeCloseTo(tall.h, 2);
    expect(checkModel(mended).problems).toEqual([]);
  });
});

describe('colours a real model names freely', () => {
  it('a near name, a known name inside a word, else a mid gray: never a failed model', () => {
    const jack = structuredClone(mockModel('jackalope')) as { parts: Array<{ name: string; color: string }> };
    const want: Record<string, [string, string]> = { antlerL: ['khaki', 'tan'], antlerR: ['light brown', 'brown'], tineL: ['Bone White', 'white'], tineR: ['zorbleglow', 'gray'] };
    for (const p of jack.parts) if (want[p.name]) p.color = want[p.name][0];
    const parsed = ModelSchema.safeParse(jack);
    expect(parsed.success).toBe(true);
    for (const p of parsed.data!.parts) if (want[p.name]) expect(p.color).toBe(want[p.name][1]);
  });
});
