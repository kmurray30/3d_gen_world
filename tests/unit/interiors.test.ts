import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { townWorld } from '../../src/shared/city/town';
import { extraWords, type Tag, type TownWord } from '../../src/shared/city/items';
import { townBuilding } from '../../src/shared/structure/gen/house';
import { structureEntity } from '../../src/shared/structure/entity';
import { Interiors, buildingOf, distanceToBuilding, insideBuilding } from '../../src/client/render/interiors';
import type { Entity, Vec3 } from '../../src/shared/types';

const decals = () => null;

function shop(id: string, pos: Vec3, yaw: number, w = 10, d = 6): Entity {
  return structureEntity(id, 'shop', townBuilding({ w, d, stories: 1, floorH: 3, roof: 'flat' }, decals), pos, yaw, 0);
}

/** A point in a building's own frame, in the world (the town's local-to-world turn). */
function at(b: Entity, x: number, y: number, z: number): Vec3 {
  const r = ((b.yaw ?? 0) * Math.PI) / 180;
  return [b.pos[0] + x * Math.cos(r) + z * Math.sin(r), b.pos[1] + y, b.pos[2] - x * Math.sin(r) + z * Math.cos(r)];
}

describe('interiors', () => {
  it('knows what is inside a closed building, turned or not, and below its eaves', () => {
    for (const yaw of [0, 90, 37]) {
      const e = shop('s', [20, 1, -5], yaw);
      const b = buildingOf(e)!;
      expect(b).toBeTruthy();
      expect(insideBuilding(b, at(e, 4.5, 1, 2.5))).toBe(true);
      expect(insideBuilding(b, at(e, -4.5, 0.2, -2.5))).toBe(true);
      // out of the front door, past the side wall, up on the roof, down in the cellar
      expect(insideBuilding(b, at(e, 0, 1, 3.6))).toBe(false);
      expect(insideBuilding(b, at(e, 5.6, 1, 0))).toBe(false);
      expect(insideBuilding(b, at(e, 0, 3.6, 0))).toBe(false);
      expect(insideBuilding(b, at(e, 0, -2, 0))).toBe(false);
      expect(distanceToBuilding(b, ...([at(e, 0, 0, 0)[0], at(e, 0, 0, 0)[2]] as [number, number]))).toBe(0);
      const out = at(e, 0, 0, 3 + 10);
      expect(distanceToBuilding(b, out[0], out[2])).toBeCloseTo(10, 1);
    }
    // fences, bridges and props are not buildings
    const fence = structureEntity('f', 'fence', { gen: 'fence', params: {}, parts: [], bounds: { w: 6, h: 1, d: 0.2 } }, [0, 0, 0], 0, 0);
    expect(buildingOf(fence)).toBeNull();
  });

  it('opens a building as the camera comes near and closes it again only well past that', () => {
    const e = shop('s', [0, 0, 0], 0);
    const ins = new Interiors();
    ins.setBuildings([e]);
    const cup: Vec3 = [1, 1, 1];
    expect(ins.containing(cup)?.id).toBe('s');
    ins.update([0, 1.6, 3 + 60]);
    expect(ins.hides(cup)).toBe(true);
    // the building itself is never hidden by its own walls
    expect(ins.hides(e.pos, 's')).toBe(false);
    ins.update([0, 1.6, 3 + ins.openWithin - 1]);
    expect(ins.hides(cup)).toBe(false);
    // between the two distances it stays as it was
    ins.update([0, 1.6, 3 + (ins.openWithin + ins.closeBeyond) / 2]);
    expect(ins.hides(cup)).toBe(false);
    ins.update([0, 1.6, 3 + ins.closeBeyond + 1]);
    expect(ins.hides(cup)).toBe(true);
    ins.update([0, 1.6, 3 + (ins.openWithin + ins.closeBeyond) / 2]);
    expect(ins.hides(cup)).toBe(true);
    // standing inside
    ins.update([0, 1.6, 0]);
    expect(ins.hides(cup)).toBe(false);
  });

  it('notices a building moved, rebuilt or taken away', () => {
    const e = shop('s', [0, 0, 0], 0);
    const ins = new Interiors();
    ins.setBuildings([e]);
    ins.update([0, 0, 100]);
    expect(ins.hides([1, 1, 1])).toBe(true);
    e.pos = [50, 0, 0];
    ins.setBuildings([e]);
    expect(ins.hides([1, 1, 1])).toBe(false);
    expect(ins.containing([51, 1, 1])?.id).toBe('s');
    ins.setBuildings([]);
    expect(ins.containing([51, 1, 1])).toBeNull();
  });

  it('hides a structure only when all of it is indoors', () => {
    const e = shop('s', [0, 0, 0], 30);
    const ins = new Interiors();
    ins.setBuildings([e]);
    ins.update([0, 0, 200]);
    const shelves = structureEntity('fit', 'fittings', { gen: 'fittings', params: {}, parts: [], bounds: { w: 9.5, h: 2, d: 5.5 } }, [0, 0, 0], 30, 0);
    const yard = structureEntity('yard', 'yard', { gen: 'yard', params: {}, parts: [], bounds: { w: 16, h: 1, d: 14 } }, [0, 0, 0], 30, 0);
    expect(ins.hidesStructure(shelves, shelves.pos)).toBe(true);
    expect(ins.hidesStructure(yard, yard.pos)).toBe(false);
  });

  it('in Everytown, shuts away what stands in shops and houses but nothing out on the streets', () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve('assets/manifest.json'), 'utf8')).words as Record<string, { t: TownWord['kind']; hm: number }>;
    const vocab: TownWord[] = Object.entries(manifest).map(([word, e]) => ({ word, kind: e.t, hm: e.hm }));
    const words: TownWord[] = [...vocab, ...extraWords(new Set(vocab.map((w) => w.word)))];
    const tags = JSON.parse(fs.readFileSync(path.resolve('src/shared/city/tags.json'), 'utf8')) as Record<string, Tag>;
    const world = townWorld(words, tags, () => null, () => null, 0);
    const ins = new Interiors();
    ins.setBuildings(world.entities.filter((e) => e.structure));
    expect(ins.count).toBeGreaterThan(40);
    const roots = world.entities.filter((e) => !e.parent && !e.structure);
    const indoors = roots.filter((e) => ins.containing(e.pos));
    // a good share of the town's things are in shops and houses
    expect(indoors.length).toBeGreaterThan(roots.length * 0.25);
    const toaster = roots.find((e) => e.word === 'toaster' && !e.state.setup)!;
    const home = ins.containing(toaster.pos);
    expect(home).toBeTruthy();
    // nobody out walking, no signpost, no street lamp is indoors
    for (const e of world.entities.filter((x) => x.state.wander || x.word === 'waysign' || x.word === 'lamppost')) expect(ins.containing(e.pos), e.word).toBeNull();
    // from the plaza the toaster is shut away; standing at it, it is drawn
    ins.update([0, 1.6, world.town.plaza.z]);
    if (distanceToBuilding(home!, 0, world.town.plaza.z) > ins.closeBeyond) expect(ins.hides(toaster.pos)).toBe(true);
    ins.update([toaster.pos[0], 1.6, toaster.pos[2] + 1.5]);
    expect(ins.hides(toaster.pos)).toBe(false);
  });
});
