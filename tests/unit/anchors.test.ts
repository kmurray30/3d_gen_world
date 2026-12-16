import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { CHUNKS } from '../../src/shared/figure/catalog/index';
import { getFigure } from '../../src/shared/figure/items';
import { measure } from '../../src/shared/figure/math';
import { anchorWorld } from '../../src/shared/figure/pose';
import { AnchorError, anchorByName, anchorRest, anchorsOf, checkContract, deriveAnchors, resolveAnchor, type AnchorSet, type FigAnchor } from '../../src/shared/figure/anchors';
import { partKinds } from '../../src/shared/figure/kinds';
import type { Figure, FigPart, Socket } from '../../src/shared/figure/types';
import { coerceParams, generate, type GenName } from '../../src/shared/structure/index';
import { checkStructureContract, decalQuad, doorHinge, structureAnchors } from '../../src/shared/structure/anchors';
import { doorParts } from '../../src/shared/structure/joints';
import type { DecalPart, DecalResolver } from '../../src/shared/structure/types';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import type { Entity, Vec3, World } from '../../src/shared/types';

interface SetEntry {
  word: string;
  structure?: { gen: string; params?: Record<string, unknown>; seed?: number };
}
const SET = JSON.parse(readFileSync(new URL('../../scripts/mvp-set.json', import.meta.url), 'utf8')) as SetEntry[];
const LOCK = JSON.parse(readFileSync(new URL('../../src/shared/figure/anchors.lock.json', import.meta.url), 'utf8')) as {
  v: number;
  figures: Record<string, { hash: string; anchors: FigAnchor[] }>;
  structures: Record<string, { hash: string; anchors: FigAnchor[] }>;
};
const decals: DecalResolver = (word) => (word === 'door' ? { file: 'door.webp', w: 261, h: 399 } : word === 'window' ? { file: 'window.webp', w: 312, h: 373 } : null);
const build = (st: NonNullable<SetEntry['structure']>) => generate(st.gen, coerceParams(st.gen as GenName, st.params ?? {}), st.seed ?? 7, decals)!;

const fig = (word: string): Figure => getFigure(word)!;
const ofType = (s: AnchorSet | FigAnchor[], type: string) => ('list' in s ? s.list : s).filter((a) => a.type === type);
const types = (s: AnchorSet) => s.list.map((a) => a.type).sort();

function thing(id: string, word: string, pos: Vec3, solid = false): Entity {
  const f = getFigure(word)!;
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind: 'object', solid, massClass: 'light', huge: false, createdAt: 0, yaw: 0 };
}
function world(...entities: Entity[]): Engine {
  const w: World = { slug: 't', rev: 1, player: { pos: [0, 0, 9], yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: 3 };
  const e = new Engine(w);
  e.idle.enabled = false;
  return e;
}
const run = (e: Engine, s: number) => {
  for (let t = 0; t < s; t += 0.05) e.update(0.05);
};

/** The same figure k times the size (every length, the slide movers' travel and the sockets with it). */
function scaled(f: Figure, k: number): Figure {
  const sc = (v: Vec3): Vec3 => [v[0] * k, v[1] * k, v[2] * k];
  const parts: FigPart[] = f.parts.map((p) => ({
    ...p,
    at: sc(p.at),
    size: sc(p.size),
    ...(p.off ? { off: sc(p.off) } : {}),
    ...(p.mover?.kind === 'slide' ? { mover: { ...p.mover, amount: (p.mover.amount ?? 0.3) * k } } : {}),
  }));
  const sockets: Socket[] | undefined = f.sockets?.map((s) => ({ ...s, at: sc(s.at), ...(s.size !== undefined ? { size: s.size * k } : {}) }));
  return measure({ ...f, parts, ...(sockets ? { sockets } : {}) });
}

/** The figure's mirror image across its centre plane (its left is now its right). */
function mirrored(f: Figure): Figure {
  const mx = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
  const mr = (v?: Vec3): Vec3 | undefined => (v ? [v[0], -v[1], -v[2]] : undefined);
  const parts: FigPart[] = f.parts.map((p) => {
    const m = p.mover;
    const ax = m?.axis ?? (m?.kind === 'slide' || m?.kind === 'spin' ? 'z' : 'x');
    // a turn about y or z, or a slide along x, goes the other way in the mirror
    const flip = m && ((m.kind !== 'slide' && ax !== 'x') || (m.kind === 'slide' && ax === 'x'));
    return {
      ...p,
      at: mx(p.at),
      ...(p.off ? { off: mx(p.off) } : {}),
      ...(p.rot ? { rot: mr(p.rot) } : {}),
      ...(p.srot ? { srot: mr(p.srot) } : {}),
      ...(m && flip && m.amount !== undefined ? { mover: { ...m, amount: -m.amount } } : {}),
    };
  });
  const sockets = f.sockets?.map((s) => ({ ...s, at: mx(s.at) }));
  return measure({ ...f, parts, ...(sockets ? { sockets } : {}) });
}

describe('anchors: the MVP set', () => {
  it('derives exactly the locked anchors for every set figure and structure (npx tsx scripts/gen-anchors.ts)', () => {
    const want = new Set(SET.map((e) => e.word));
    expect(new Set([...Object.keys(LOCK.figures), ...Object.keys(LOCK.structures)])).toEqual(want);
    for (const en of SET) {
      if (en.structure) {
        const set = structureAnchors(build(en.structure));
        expect(set.list, en.word).toEqual(LOCK.structures[en.word].anchors);
        expect(set.hash, en.word).toBe(LOCK.structures[en.word].hash);
      } else {
        const set = deriveAnchors(fig(en.word));
        expect(set.list, en.word).toEqual(LOCK.figures[en.word].anchors);
        expect(set.hash, en.word).toBe(LOCK.figures[en.word].hash);
      }
    }
  });

  it('every set figure meets its class contract, every set structure the structure contract', () => {
    for (const en of SET) {
      if (en.structure) expect(checkStructureContract(build(en.structure)), en.word).toEqual([]);
      else expect(checkContract(fig(en.word)).missing, en.word).toEqual([]);
    }
  });

  it('every set socket is named as its anchor, but for the sockets helpers make for words outside the set', () => {
    for (const en of SET) {
      if (en.structure) continue;
      const f = fig(en.word);
      for (const s of f.sockets ?? []) {
        const a = anchorsOf(f).list.find((x) => x.sock === s.name);
        expect(a, `${en.word} ${s.name}`).toBeDefined();
        if (s.name !== 'hand' && !(en.word === 'car' && s.name === 'seat')) expect(a!.name, en.word).toBe(s.name);
      }
    }
  });

  it('fixtures: the toaster has 2 slots, the pool table 6 pockets, the sofa 3 seats; no openings on the box of chocolates, the football, the camcorder', () => {
    const toaster = anchorsOf(fig('toaster'));
    expect(ofType(toaster, 'slot').map((a) => a.name)).toEqual(['slot', 'slot2']);
    expect(anchorRest(fig('toaster'), anchorByName(fig('toaster'), 'slot')!)[2]).toBeCloseTo(-0.036, 3);
    expect(ofType(anchorsOf(fig('pool table')), 'pocket')).toHaveLength(6);
    expect(ofType(anchorsOf(fig('sofa')), 'seat').map((a) => a.name)).toEqual(['seatR', 'seat', 'seatL']);
    for (const w of ['box of chocolates', 'football', 'camcorder']) {
      const s = anchorsOf(fig(w));
      expect([...ofType(s, 'slot'), ...ofType(s, 'inside'), ...ofType(s, 'pocket')], w).toEqual([]);
    }
    // the box of chocolates still opens: its lid has a hinge and a grip
    expect(ofType(anchorsOf(fig('box of chocolates')), 'hinge')).toHaveLength(1);
  });

  it('tags parts by kind: kit joints, exact stems, mover fallbacks and overrides; nothing by prefix', () => {
    const k = (w: string) => partKinds(fig(w));
    expect(k('toaster').get('lever')?.kind).toBe('lever');
    expect(k('blacksmith').get('handR')?.kind).toBe('hand');
    expect(k('pool table').get('cyl7')).toEqual({ kind: 'opening', src: 'override' });
    expect(k('lantern').get('handle')?.kind).toBe('handle');
    // `hand` is not a prefix of `handle`: the lantern has no hand
    expect([...k('lantern').values()].some((t) => t.kind === 'hand')).toBe(false);
  });
});

describe('anchors: tops', () => {
  it('a bunk bed: @top is the derived top (the upper bunk); attaching with no where or bunk_bed_1@top goes there, bunk_bed_1.topL2 to the lower bunk', () => {
    const bunk = fig('bunk bed');
    const top = resolveAnchor(bunk, 'bunk_bed_1@top', 'point');
    expect(top.ok && top.anchors.map((a) => a.name)).toEqual(['top']);
    // test and set fields match every top
    const all = resolveAnchor(bunk, 'bunk_bed_1@top', 'set');
    expect(all.ok && all.anchors.map((a) => a.name).sort()).toEqual(['top', 'topL2']);
    const e = world(thing('bunk_bed_1', 'bunk bed', [0, 0, 0]), thing('a', 'boy', [2, 0, 0]), thing('b', 'boy', [3, 0, 0]), thing('c', 'boy', [4, 0, 0]));
    e.run([{ op: 'attach', id: 'a', to: 'bunk_bed_1' }]);
    e.run([{ op: 'attach', id: 'b', to: 'bunk_bed_1', where: 'bunk_bed_1@top' }]);
    e.run([{ op: 'attach', id: 'c', to: 'bunk_bed_1', where: 'bunk_bed_1.topL2' }]);
    run(e, 0.2);
    const y = (id: string) => e.world.worldPos(e.world.get(id)!)[1];
    expect(e.world.get('a')!.anchor).toBe('@top');
    expect(e.world.get('b')!.anchor).toBe('@top');
    expect(e.world.get('c')!.anchor).toBe('@topL2');
    expect(y('a')).toBeCloseTo(anchorRest(bunk, anchorByName(bunk, 'top')!)[1], 3);
    expect(y('a')).toBeGreaterThan(1.5);
    expect(y('b')).toBeCloseTo(y('a'), 5);
    expect(y('c')).toBeCloseTo(0.58, 2);
  });

  it("the blacksmith's @top is his own top, not his anvil's", () => {
    const f = fig('blacksmith');
    const r = resolveAnchor(f, 'smith@top', 'point');
    expect(r.ok).toBe(true);
    const top = r.ok ? r.anchors[0] : undefined;
    expect(top?.name).toBe('top');
    expect(anchorRest(f, top!)[1]).toBeGreaterThan(1.5);
    const anvil = anchorByName(f, 'topR2')!;
    expect(anvil.on).toBe('anvil');
    expect(anchorRest(f, anvil)[1]).toBeLessThan(1);
  });

  it('a ball dropped on a chair rests on its seat (0.50 m, not its 0.92 m back) where it fell, as an occupant of its top', () => {
    const chair = fig('chair');
    expect(chair.heightM).toBeGreaterThan(0.85);
    const e = world(thing('chair_1', 'chair', [0, 0, 0], true), thing('ball_1', 'tennis ball', [0.06, 1.5, 0.04]));
    const events: EngineEvent[] = [];
    e.on((ev) => events.push(ev));
    e.run([{ op: 'drop', id: 'ball_1' }]);
    run(e, 2);
    const ball = e.world.get('ball_1')!;
    expect(ball.parent).toBe('chair_1');
    expect(ball.anchor).toBe('@top');
    const p = e.world.worldPos(ball);
    expect(p[1]).toBeCloseTo(0.5, 2);
    expect(p[0]).toBeCloseTo(0.06, 5);
    expect(p[2]).toBeCloseTo(0.04, 5);
    expect(events.some((ev) => ev.type === 'land' && ev.on === 'chair_1')).toBe(true);
  });

  it("the store's top is its roof slab at 2.9 m (and a stand), not its parapet at 3.25 m", () => {
    const store = SET.find((x) => x.word === 'store')!.structure!;
    const s = structureAnchors(build(store));
    const top = s.list.find((a) => a.name === 'top')!;
    expect(top.u[1]).toBeCloseTo(2.9, 3);
    expect(s.list.find((a) => a.type === 'stand')?.u[1]).toBeCloseTo(2.9, 3);
  });
});

describe('anchors: structures', () => {
  it("a house's door hinges on the side the renderer swings it by, with a grip on its free edge and the doorway inside", () => {
    const house = build(SET.find((x) => x.word === 'house')!.structure!);
    const set = structureAnchors(house);
    const door = house.parts[doorParts(house)[0]] as DecalPart;
    const h = doorHinge(decalQuad(door), [0, 0, 1])!;
    const hinge = set.list.find((a) => a.type === 'hinge' && a.on === 'door')!;
    expect(hinge.u[0]).toBeCloseTo(h.hinge[0], 3);
    expect(hinge.ax).toBe('y');
    const grip = set.list.find((a) => a.type === 'grip' && a.on === 'door')!;
    expect(Math.sign(grip.u[0] - hinge.u[0])).toBe(-Math.sign(h.hinge[0] - door.pos[0]));
    expect(set.list.filter((a) => a.type === 'inside')).toHaveLength(1);
  });

  it("the well's bucket is a vertical slider gripped from above, its crank a hinge", () => {
    const well = structureAnchors(build(SET.find((x) => x.word === 'well')!.structure!));
    const slider = well.list.find((a) => a.type === 'slider' && a.on === 'bucket')!;
    expect(slider.ax).toBe('y');
    const grip = well.list.find((a) => a.type === 'grip' && a.on === 'bucket')!;
    expect(grip.u[1]).toBeGreaterThan(slider.u[1]);
    expect(well.list.some((a) => a.type === 'hinge' && a.on === 'crank')).toBe(true);
  });
});

describe('anchors: resolution', () => {
  it('point fields need one, place fields take the first free one that fits, NO_SLOT when none is', () => {
    const t = fig('toaster');
    const amb = resolveAnchor(t, 'self@slot', 'point', { strict: false });
    expect(amb.ok ? 'ok' : amb.code).toBe('ANCHOR_AMBIGUOUS');
    const first = resolveAnchor(t, 'self@slot', 'place', { strict: false });
    expect(first.ok && first.anchors[0].name).toBe('slot');
    const second = resolveAnchor(t, 'self@slot', 'place', { strict: false, free: (a) => a.name !== 'slot' });
    expect(second.ok && second.anchors[0].name).toBe('slot2');
    const none = resolveAnchor(t, 'self@slot', 'place', { strict: false, free: () => false });
    expect(none.ok ? 'ok' : none.code).toBe('NO_SLOT');
    // a slice of bread fits a slot, a football does not
    const bread: Vec3 = [0.112, 0.09, 0.013];
    expect(resolveAnchor(t, 'self@slot', 'place', { strict: false, item: bread }).ok).toBe(true);
    const ball = resolveAnchor(t, 'self@slot', 'place', { strict: false, item: [0.2, 0.3, 0.2] });
    expect(ball.ok ? 'ok' : ball.code).toBe('NO_SLOT');
  });

  it('names match exactly: `hand` never reaches a `handle`, and a missing one is ANCHOR_MISSING, thrown when strict', () => {
    const lantern = fig('lantern');
    const r = resolveAnchor(lantern, 'self.hand', 'part', { strict: false });
    expect(r.ok ? 'ok' : r.code).toBe('ANCHOR_MISSING');
    expect(() => resolveAnchor(lantern, 'self.hand', 'part', { strict: true })).toThrow(AnchorError);
    const part = resolveAnchor(lantern, 'self.handle', 'part', { strict: false });
    expect(part.ok && part.part).toBe('handle');
    // a part name in a shared program is refused
    const shared = resolveAnchor(lantern, 'self.handle', 'part', { strict: false, cls: 'shared' });
    expect(shared.ok ? 'ok' : shared.code).toBe('NAME_IN_SHARED');
    // a v1 socket name still finds its anchor (a person's `hand` is handR)
    expect(anchorByName(fig('blacksmith'), 'hand')?.name).toBe('handR');
  });

  it('a pose step on a part that is not there warns ANCHOR_MISSING instead of failing in silence, and throws when strict', () => {
    const strict = process.env.ANCHORS_STRICT;
    try {
      process.env.ANCHORS_STRICT = '0';
      const e = world(thing('t', 'toaster', [0, 0, 0]));
      const warns: Array<{ code?: string; msg: string }> = [];
      e.on((ev) => {
        if (ev.type === 'warn') warns.push(ev);
      });
      e.run([{ op: 'pose', id: 't', part: 'nosuchpart', rot: [0, 10, 0], dur: 0.1 }]);
      run(e, 0.3);
      expect(warns.map((w) => w.code)).toEqual(['ANCHOR_MISSING']);
      expect(e.world.get('t')!.pose).toBeUndefined();
      process.env.ANCHORS_STRICT = '1';
      const s = world(thing('t', 'toaster', [0, 0, 0]));
      s.run([{ op: 'pose', id: 't', part: 'nosuchpart', rot: [0, 10, 0], dur: 0.1 }]);
      expect(() => run(s, 0.3)).toThrow(AnchorError);
    } finally {
      process.env.ANCHORS_STRICT = strict;
    }
  });

  it('a pose step claims its channel on the part it resolves to, so `Door` and `door` are one channel', () => {
    const e = world(thing('f', 'refrigerator', [0, 0, 0]));
    e.run([{ op: 'pose', id: 'f', part: 'Door', rot: [0, 80, 0], dur: 0.4 }]);
    run(e, 0.1);
    e.run([{ op: 'pose', id: 'f', part: 'door', rot: [0, 0, 0], dur: 0.2 }]);
    run(e, 0.6);
    // the second preempted the first: the door is back at rest
    expect(e.world.get('f')!.pose).toBeUndefined();
  });
});

describe('anchors: variants', () => {
  it('a re-themed toaster (renamed parts, lever moved to the other side) keeps its anchors and travel (§1.7)', () => {
    const t = fig('toaster');
    const base = anchorsOf(t);
    const slotHosts = ofType(base, 'slot').map((a) => a.on);
    const rename: Record<string, string> = { body: 'shell', lever: 'handle', [slotHosts[0]]: 'slotA', [slotHosts[1]]: 'slotB' };
    const re = (n?: string) => (n === undefined ? n : (rename[n] ?? n));
    const parts = t.parts.map((p) => ({ ...p, name: re(p.name)!, ...(p.parent ? { parent: re(p.parent) } : {}), ...(p.name === 'lever' ? { at: [-p.at[0], p.at[1], p.at[2]] as Vec3 } : {}) }));
    const themed = measure({ ...t, key: 'toaster (themed)', parts, sockets: t.sockets?.map((s) => ({ ...s, ...(s.part ? { part: re(s.part) } : {}) })) });
    const now = deriveAnchors(themed);
    expect(types(now)).toEqual(types(base));
    expect(ofType(now, 'slot').map((a) => a.name)).toEqual(['slot', 'slot2']);
    expect(ofType(now, 'slider')[0].m?.travel).toBe(ofType(base, 'slider')[0].m?.travel);
    expect(ofType(now, 'slider')[0].on).toBe('handle');
    expect(ofType(now, 'slider')[0].side).toBe('r');
    expect(ofType(base, 'slider')[0].side).toBe('l');
  });

  it('anchors keep their names, hosts and places on a figure scaled 0.25 and 3 times', () => {
    for (const w of ['toaster', 'sofa', 'dresser', 'man', 'dog']) {
      const f = fig(w);
      const base = deriveAnchors(f);
      for (const k of [0.25, 3]) {
        const s = deriveAnchors(scaled(f, k));
        expect(s.list.map((a) => [a.name, a.type, a.on]), `${w} x${k}`).toEqual(base.list.map((a) => [a.name, a.type, a.on]));
        s.list.forEach((a, i) => {
          const b = base.list[i];
          for (let j = 0; j < 3; j++) expect(a.u[j], `${w} x${k} ${a.name}`).toBeCloseTo(b.u[j], 2);
          if (a.ext && b.ext) expect(a.ext[0], `${w} x${k} ${a.name}`).toBeCloseTo(b.ext[0] * k, 2);
        });
      }
    }
  });

  it("a mirrored figure's anchors are its own with left and right swapped", () => {
    for (const w of ['toaster', 'sofa', 'pool table', 'man', 'dog']) {
      const f = fig(w);
      const base = deriveAnchors(f);
      const m = deriveAnchors(mirrored(f));
      expect(types(m), w).toEqual(types(base));
      const sides = (s: AnchorSet) => s.list.map((a) => `${a.type}:${a.side}`).sort();
      const flipped = (s: AnchorSet) => s.list.map((a) => `${a.type}:${a.side === 'l' ? 'r' : a.side === 'r' ? 'l' : 'c'}`).sort();
      expect(sides(m), w).toEqual(flipped(base));
    }
  });

  it('an anchor rides its part and turns and scales with its owner', () => {
    const t = fig('toaster');
    const lever = anchorByName(t, 'gripL')!;
    const rest = anchorWorld({ yaw: 0, flip: false, scale: 1, state: {} }, t, lever).at;
    const down = anchorWorld({ yaw: 0, flip: false, scale: 1, state: {}, pose: { lever: { t: [0, -0.09, 0] } } }, t, lever).at;
    expect(down[1]).toBeCloseTo(rest[1] - 0.09, 5);
    const big = anchorWorld({ yaw: 90, flip: false, scale: 2, state: {} }, t, lever).at;
    expect(big[1]).toBeCloseTo(rest[1] * 2, 5);
    expect(big[2]).toBeCloseTo(-rest[0] * 2, 5); // +x turned 90 degrees points along -z
  });
});

describe('anchors: audit rows (§8.3)', () => {
  it("shrink() scales sockets: the fairy's and the dolly's hand sockets merge with their hands", () => {
    for (const w of ['fairy', 'dolly']) {
      const f = fig(w);
      const hands = ofType(anchorsOf(f), 'hand');
      expect(hands.map((a) => a.name).sort(), w).toEqual(['handL', 'handR']);
      // each hand socket lies within the merge distance (0.25 host sizes) of its hand, so it is that hand's anchor
      for (const s of f.sockets ?? []) if (s.kind === 'hand') expect(hands.some((a) => a.sock === s.name), `${w} ${s.name}`).toBe(true);
    }
  });

  it('animals-b names its extra parts the same on every build', () => {
    const entries = CHUNKS['animals-b'];
    let checked = 0;
    for (const en of entries) {
      const a = en.f().parts.map((p) => p.name);
      if (!a.some((n) => /^q\d+$/.test(n))) continue;
      expect(en.f().parts.map((p) => p.name), en.key).toEqual(a);
      if (++checked >= 12) break;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
