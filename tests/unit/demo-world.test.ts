import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { demoWorld, demoWords, TABLE_H } from '../../src/shared/demo-world';
import { presetWorld, PRESET_NAMES } from '../../src/shared/engine/presets';
import { withSetups } from '../../src/shared/engine/setups';
import { figureFor } from '../../src/shared/figure/items';
import { MAX_ENTITIES, WORLD_RADIUS, type Entity } from '../../src/shared/types';

const SET = (JSON.parse(readFileSync(new URL('../../scripts/mvp-set.json', import.meta.url), 'utf8')) as Array<{ word: string }>).map((x) => x.word);
const build = () => demoWorld('phase1-test', () => null, () => null, 0);

/** Footprint on the ground, axis-aligned for the yaws the demo uses (multiples of 90°). */
function footprint(e: Entity): { x0: number; x1: number; z0: number; z1: number } {
  let hw = 0.15;
  let hd = 0.15;
  if (e.structure) {
    hw = e.structure.bounds.w / 2;
    hd = e.structure.bounds.d / 2;
  } else {
    const f = figureFor(e.word);
    if (f) {
      hw = f.view === 'side' ? f.halfD : f.halfW;
      hd = f.view === 'side' ? f.halfW : f.halfD;
    }
  }
  if (Math.abs((((e.yaw ?? 0) % 180) + 180) % 180 - 90) < 1) [hw, hd] = [hd, hw];
  return { x0: e.pos[0] - hw, x1: e.pos[0] + hw, z0: e.pos[2] - hd, z1: e.pos[2] + hd };
}

describe('the Phase 1 demo world', () => {
  it('stands up every word of the MVP set but the player, once each', () => {
    const words = demoWords();
    expect(SET).toHaveLength(89);
    expect(words.filter((w, i) => words.indexOf(w) !== i)).toEqual([]);
    expect([...words].sort()).toEqual(SET.filter((w) => w !== 'you').sort());
    const placed = new Set(build().entities.map((e) => e.word));
    for (const w of words) expect(placed.has(w), w).toBe(true);
  });

  it('draws every thing that is not a structure from its catalog figure', () => {
    for (const e of build().entities) if (!e.structure) expect(figureFor(e.word), e.word).not.toBeNull();
  });

  it('fits: under the entity cap, inside the meadow, nothing on the ground overlapping', () => {
    const { entities, player } = build();
    expect(entities.length).toBeLessThanOrEqual(MAX_ENTITIES);
    expect(new Set(entities.map((e) => e.id)).size).toBe(entities.length);
    const ground = entities.filter((e) => e.pos[1] === 0);
    for (const e of entities) {
      const f = footprint(e);
      expect(Math.hypot(Math.max(-f.x0, f.x1), Math.max(-f.z0, f.z1)), e.id).toBeLessThan(WORLD_RADIUS - 3);
    }
    for (let i = 0; i < ground.length; i++)
      for (let j = i + 1; j < ground.length; j++) {
        const a = footprint(ground[i]);
        const b = footprint(ground[j]);
        const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.02 && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 0.02;
        expect(overlap, `${ground[i].id} and ${ground[j].id}`).toBe(false);
      }
    // the player starts on the avenue, clear of everything
    for (const e of ground) {
      const f = footprint(e);
      const inside = player.pos[0] > f.x0 - 0.5 && player.pos[0] < f.x1 + 0.5 && player.pos[2] > f.z0 - 0.5 && player.pos[2] < f.z1 + 0.5;
      expect(inside, e.id).toBe(false);
    }
  });

  it('stands small things on tables at the test surface height', () => {
    const { entities } = build();
    const raised = entities.filter((e) => e.pos[1] > 0 && !e.state.orbit);
    expect(raised.map((e) => e.word)).toContain('toaster');
    for (const e of raised) {
      expect(e.pos[1]).toBeCloseTo(TABLE_H, 5);
      const under = entities.filter((t) => t.word === 'table').some((t) => {
        const f = footprint(t);
        return e.pos[0] >= f.x0 && e.pos[0] <= f.x1 && e.pos[2] >= f.z0 && e.pos[2] <= f.z1;
      });
      expect(under, e.id).toBe(true);
    }
  });

  it('is deterministic and is the phase1 preset', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
    expect(PRESET_NAMES).toContain('phase1');
    const w = presetWorld('phase1', 'phase1-test', () => null, () => null, undefined, 0);
    expect(w.preset).toBe('phase1');
    // the preset runs each thing's setup (bread in the toaster, milk in the fridge), deterministically
    expect(w.entities.length).toBe(withSetups(build()).entities.length);
    expect(w.entities.length).toBeGreaterThan(build().entities.length);
    expect(JSON.stringify(presetWorld('phase1', 'phase1-test', () => null, () => null, undefined, 0))).toBe(JSON.stringify(w));
  });
});
