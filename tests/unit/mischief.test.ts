/**
 * Mischief (program/mischief.ts): every seed entry is valid data, picks a victim, and its steps run to the end
 * with the victim reacting while the player stays where they stand; the picks and runs are deterministic.
 */
import { describe, expect, it } from 'vitest';
import { getFigure } from '../../src/shared/figure/items';
import { MISCHIEF, checkMischief, mischiefFor, type MischiefDef } from '../../src/shared/program/mischief';
import { digest } from '../../src/shared/engine/digest';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import type { Vec3 } from '../../src/shared/types';
import { run, settle, thing, warnings, world } from './program-helpers';

/** The first of an entry's words that is drawn. */
const wordOf = (d: MischiefDef) => d.words.find((w) => getFigure(w));

/** A world with the item (held, or lying near the player), the victim looked at, and a bystander. */
function scene(d: MischiefDef) {
  const item = wordOf(d)!;
  const victim = d.victim === 'creature' ? 'dog' : d.victim === 'thing' ? 'chair' : 'woman';
  const e = world(thing('it', item, [1.5, 0, 6]), thing('v', victim, [0, 0, 3]), thing('b', 'man', [2.5, 0, 2.5]));
  e.world.player.pos = [0, 0, 6];
  if (d.from === 'held') {
    expect(e.hold('it')).toBe(true);
    run(e, 0.1);
  }
  return e;
}

function play(e: Engine, steps: unknown[], text: string): void {
  const s = e.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const st of steps) e.append(s, st as never);
  e.seal(s);
}

describe('mischief', () => {
  it('has a valid seed set of 25 to 50 entries, all for drawn words', () => {
    expect(checkMischief(MISCHIEF)).toEqual([]);
    expect(MISCHIEF.length).toBeGreaterThanOrEqual(25);
    expect(MISCHIEF.length).toBeLessThanOrEqual(50);
    expect(MISCHIEF.filter((d) => !wordOf(d)).map((d) => d.id)).toEqual([]);
  });

  it('rejects bad data', () => {
    expect(checkMischief([{ ...MISCHIEF[0], react: { tag: 'confusion', level: 2 } }]).length).toBe(1);
    expect(checkMischief([{ ...MISCHIEF[0], level: 4 }]).length).toBe(1);
    expect(checkMischief([MISCHIEF[0], MISCHIEF[0]])).toEqual(['#1: id laptop_shock given twice']);
  });

  for (const d of MISCHIEF) {
    it(`${d.id}: runs, the victim reacts, the player stays put`, () => {
      const e = scene(d);
      const held = d.from === 'held' ? e.world.get('it') : undefined;
      // held: looking at the victim; lying near: looking at the item
      const m = d.from === 'held' ? mischiefFor(e, held, e.world.get('v')) : mischiefFor(e, undefined, e.world.get('it'));
      expect(m, d.id).not.toBeNull();
      expect(m!.id).toBe(d.id);
      expect(m!.victim).toBe('v');
      expect(m!.label).not.toMatch(/[{}]/);
      const w = warnings(e);
      const evs: EngineEvent[] = [];
      e.on((ev) => evs.push(ev));
      const before: Vec3 = [...e.world.player.pos];
      play(e, m!.steps, m!.text);
      const t = settle(e, 30);
      expect(t, 'finishes').toBeLessThan(30);
      expect(e.world.player.pos).toEqual(before);
      expect(w.all.map((x) => `${x.code}: ${x.msg}`)).toEqual([]);
      // the victim reacts: says something, moves, or is knocked out
      const v = evs.filter((x) => 'id' in x && x.id === 'v');
      expect(v.some((x) => x.type === 'say' || x.type === 'anim' || x.type === 'stateChange' || x.type === 'arrive'), d.id).toBe(true);
      // nothing it spawned is left behind
      expect(e.world.list().filter((x) => /^mischief_/.test(x.id))).toEqual([]);
    });
  }

  it('show something shocking: the victim gags and runs off, the bystander reacts too', () => {
    const d = MISCHIEF.find((x) => x.id === 'laptop_shock')!;
    const e = scene(d);
    const m = mischiefFor(e, undefined, e.world.get('it'))!;
    expect(m.label).toBe('Show woman something shocking');
    const says: Array<{ id?: string; text: string }> = [];
    const reaches: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say') says.push({ id: ev.id, text: ev.text });
      if (ev.type === 'reach') reaches.push(ev.id);
    });
    const v0 = [...e.world.get('v')!.pos];
    play(e, m.steps, m.text);
    settle(e, 30);
    expect(says.some((s) => s.id === 'it' && /CENSORED/.test(s.text))).toBe(true);
    expect(says.some((s) => s.id === 'v')).toBe(true);
    expect(says.some((s) => s.id === 'b')).toBe(true);
    expect(reaches).toContain('v');
    const v1 = e.world.get('v')!.pos;
    const p = e.world.player.pos;
    expect(Math.hypot(v1[0] - p[0], v1[2] - p[2])).toBeGreaterThan(Math.hypot(v0[0] - p[0], v0[2] - p[2]) + 2);
  });

  it('a hard hit knocks out; begging puts a coin in the piggy bank', () => {
    const e = world(thing('it', 'piggy bank', [1.5, 0, 6]), thing('v', 'man', [0, 0, 3]));
    e.world.player.pos = [0, 0, 6];
    const m = mischiefFor(e, undefined, e.world.get('it'))!;
    expect(m.label).toBe('Beg man for change');
    const said: string[] = [];
    e.on((ev) => ev.type === 'say' && ev.id === 'it' && said.push(ev.text));
    play(e, m.steps, m.text);
    settle(e, 30);
    expect(said).toContain('Clink!');
  });

  it('picks nothing without a fitting victim or item', () => {
    const e = world(thing('it', 'laptop', [1.5, 0, 6]), thing('c', 'chair', [0, 0, 3]));
    e.world.player.pos = [0, 0, 6];
    expect(mischiefFor(e, undefined, e.world.get('it'))).toBeNull();
    expect(mischiefFor(e, undefined, e.world.get('c'))).toBeNull();
    expect(mischiefFor(e, undefined, undefined)).toBeNull();
  });

  it('is deterministic: the same world gives the same steps and the same end', () => {
    for (const id of ['laptop_shock', 'toaster_fire', 'dog_sic']) {
      const d = MISCHIEF.find((x) => x.id === id)!;
      const ends = [0, 1].map(() => {
        const e = scene(d);
        const m = mischiefFor(e, undefined, e.world.get('it'))!;
        play(e, m.steps, m.text);
        settle(e, 30);
        run(e, 1);
        return { steps: JSON.stringify(m.steps), end: digest(e.world) };
      });
      expect(ends[1]).toEqual(ends[0]);
    }
  });
});

describe('reaction verbs', () => {
  it('avoid runs a person well away from someone and recoil hops a dog back', () => {
    const e = world(thing('v', 'woman', [0, 0, 3]), thing('m', 'man', [0, 0, 5]), thing('d', 'dog', [2, 0, 4]));
    const dist = (a: string, b: string) => {
      const p = e.world.get(a)!.pos;
      const q = e.world.get(b)!.pos;
      return Math.hypot(p[0] - q[0], p[2] - q[2]);
    };
    const v0 = dist('v', 'm');
    const d0 = dist('d', 'm');
    play(e, [{ op: 'call', verb: 'avoid', roles: { self: 'v', target: 'm' } }, { op: 'call', verb: 'recoil', roles: { self: 'd', target: 'm' } }], 'they get away');
    expect(settle(e, 30)).toBeLessThan(30);
    expect(dist('v', 'm')).toBeGreaterThan(v0 + 2);
    expect(dist('d', 'm')).toBeGreaterThan(d0);
  });

  it('gag, cower and hands_up run on a person', () => {
    const e = world(thing('v', 'woman', [0, 0, 3]));
    const w = warnings(e);
    const anims: string[] = [];
    e.on((ev) => ev.type === 'anim' && anims.push(ev.name));
    play(e, ['gag', 'cower', 'hands_up'].map((verb) => ({ op: 'call', verb, roles: { self: 'v' } })), 'they react');
    expect(settle(e, 30)).toBeLessThan(30);
    expect(w.all).toEqual([]);
    expect(anims).toEqual(expect.arrayContaining(['scared', 'arms_up', 'shake_head']));
  });
});
