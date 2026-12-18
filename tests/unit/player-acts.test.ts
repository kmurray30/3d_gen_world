/**
 * Universal rule 23: every offered action is something the player does with their own body or what they hold. A
 * creature is never a button's performer ("make the baby wail at someone", "set the dog on them"): what it does is
 * the reaction to what the player did to it (spanked, the baby wails). Creatures get acts themed to what they are.
 *
 * The sweep walks every word in the catalog: no item entry makes anything alive do it unless the player holds it,
 * nothing alive looked at offers its own behaviour, and every evil button on a creature starts with the player
 * acting. Then the themed acts: the baby, the dog, the cat and the fairy each get theirs first.
 */
import { describe, expect, it } from 'vitest';
import { figureKeys, getFigure } from '../../src/shared/figure/items';
import { DIRECT_MISCHIEF, MISCHIEF, isKindOf, mischiefDefsFor, mischiefFor, playerDoes } from '../../src/shared/program/mischief';
import { planActions } from '../../src/shared/engine/player-actions';
import type { Step2 } from '../../src/shared/program/schema';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { settle, thing, warnings, world } from './program-helpers';

const ACTS = new Set(['anim', 'reach', 'say', 'move', 'spawn', 'effect', 'call', 'pose', 'operate']);
const PLAYER = new Set(['player', PLAYER_BODY]);

/** The steps in the order they start: a par's together, as one group. */
function groups(steps: readonly Step2[]): Step2[][] {
  const out: Step2[][] = [];
  for (const s of steps) {
    if (s.op === 'par') out.push(s.do.flatMap((x) => (x.op === 'par' ? x.do : [x])));
    else out.push([s]);
  }
  return out;
}

/** Who acts in a step (the one it moves, says or calls for), or null for a step that does nothing visible. */
function actor(s: Step2): string | null {
  if (!ACTS.has(s.op)) return null;
  if (s.op === 'call') return s.roles.self ?? null;
  if (s.op === 'spawn') return null;
  return 'id' in s && typeof s.id === 'string' ? s.id : null;
}

/** The first group of steps that has anyone act has the player in it: they start it, nobody starts on their own. */
function playerStarts(steps: readonly Step2[]): boolean {
  for (const g of groups(steps)) {
    const who = g.map(actor).filter((x): x is string => x !== null && !x.startsWith('mischief_'));
    if (who.length) return who.some((x) => PLAYER.has(x));
  }
  return false;
}

/** Every catalog word in one world, far apart. */
function catalog(): { e: Engine; ids: string[] } {
  const keys = figureKeys();
  const e = world(...keys.map((k, i) => thing(`x${i}`, k, [(i % 60) * 8, 0, Math.floor(i / 60) * 8])));
  e.world.player.pos = [0, 0, -4];
  return { e, ids: keys.map((_, i) => `x${i}`).filter((id) => e.world.has(id)) };
}

const alive = (e: Engine, id: string) => (e.props(e.world.get(id)!)?.flags ?? []).includes('alive');

describe('universal rule 23: the player does every offered action', () => {
  it('no item entry tells anything alive to do it: a creature is used only held, the player moving it', () => {
    const { e, ids } = catalog();
    const bad: string[] = [];
    let checked = 0;
    for (const id of ids) {
      const x = e.world.get(id)!;
      for (const d of mischiefDefsFor(x)) {
        checked++;
        if (!playerDoes(e, d, x)) bad.push(`${x.word}: ${d.id} (${d.from})`);
      }
    }
    expect(checked).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  });

  it('no button is worded as an order to someone else ("Make the baby...", "Have the cat...", "Set the dog on...")', () => {
    const order = /^(make|have|let|get|tell|order|command|set) (the |a |an )?\{item\}/i;
    for (const d of [...MISCHIEF, ...DIRECT_MISCHIEF]) {
      expect(d.label, d.id).not.toMatch(order);
      for (const l of Object.values('labels' in d ? (d.labels ?? {}) : {})) expect(l, d.id).not.toMatch(order);
    }
  });

  it('everything alive in the catalog, looked at: the evil button is the player\u2019s own act on it, never its own behaviour', () => {
    const { e, ids } = catalog();
    const direct = new Set(DIRECT_MISCHIEF.map((d) => d.id));
    const bad: string[] = [];
    let offered = 0;
    for (const id of ids.filter((i) => alive(e, i))) {
      const x = e.world.get(id)!;
      for (let n = 0; n < 3; n++) {
        x.state.pranked = n;
        const m = mischiefFor(e, undefined, x);
        if (!m) break;
        offered++;
        if (!direct.has(m.id)) bad.push(`${x.word}: ${m.id} (its own)`);
        else if (!playerStarts(m.steps)) bad.push(`${x.word}: ${m.id} (the player does not start it)`);
      }
    }
    expect(offered).toBeGreaterThan(300);
    expect(bad).toEqual([]);
  });

  it('every evil button with a creature held starts with the player moving it', () => {
    let held = 0;
    const words = ['dog', 'cat', 'snake', 'spider', 'goldfish', 'goose', 'duck', 'doll', 'puppet', 'baby'].filter((w) => getFigure(w));
    for (const w of words) {
      const e = world(thing('it', w, [0.5, 0, 6]), thing('v', 'woman', [0, 0, 3]));
      e.world.player.pos = [0, 0, 6];
      if (!e.hold('it')) continue;
      e.step();
      const m = mischiefFor(e, e.world.get('it'), e.world.get('v'));
      if (!m) continue;
      held++;
      expect(playerStarts(m.steps), `${w}: ${m.id}`).toBe(true);
    }
    expect(held).toBeGreaterThanOrEqual(5);
  });

  it('every direct entry starts with the player\u2019s own act, on every kind it is for', () => {
    for (const d of DIRECT_MISCHIEF) {
      const word = (d.kinds ?? (d.on === 'creature' ? ['dog'] : ['woman'])).find((w) => getFigure(w));
      expect(word, d.id).toBeDefined();
      const e = world(thing('v', word!, [0, 0, 3]));
      e.world.player.pos = [0, 0, 6];
      for (let n = 0; n < 40; n++) {
        e.world.get('v')!.state.pranked = n;
        const m = mischiefFor(e, undefined, e.world.get('v'));
        if (m?.id !== d.id) continue;
        expect(playerStarts(m.steps), d.id).toBe(true);
        break;
      }
    }
  });
});

describe('universal rule 23: acts themed to what a creature is', () => {
  const KINDS: Array<[string, RegExp]> = [
    ['baby', /^(Spank|Tickle|Blow a raspberry|Steal|Boop)/],
    ['dog', /^(Boop|Pull|Rub|Pretend)/],
    ['cat', /^(Boop|Pull|Stroke)/],
    ['fairy', /^(Tickle|Flick|Blow)/],
  ];
  for (const [word, re] of KINDS) {
    it(`a ${word}: the first press is one themed to it, done by the player; the ${word} reacts and remembers`, () => {
      const e = world(thing('v', word, [0, 0, 4.6]));
      e.world.player.pos = [0, 0, 6];
      const plan = planActions(e, 'v');
      expect(plan.evil.label, word).toMatch(re);
      const m = mischiefFor(e, undefined, e.world.get('v'))!;
      const d = DIRECT_MISCHIEF.find((x) => x.id === m.id)!;
      expect(d.kinds && isKindOf(e.world.get('v')!, d.kinds)).toBe(true);
      const W = warnings(e);
      const evs: EngineEvent[] = [];
      e.on((ev) => evs.push(ev));
      const s = e.open(undefined, m.text, { actor: 'player', verb: 'command' });
      for (const st of m.steps) e.append(s, st);
      e.seal(s);
      expect(settle(e, 30)).toBeLessThan(30);
      expect(W.all.map((x) => `${x.code}: ${x.msg}`)).toEqual([]);
      // the player's hand or body does it, then the creature reacts
      const first = evs.findIndex((x) => (x.type === 'reach' || x.type === 'anim') && PLAYER.has(x.id));
      const react = evs.findIndex((x) => (x.type === 'say' || x.type === 'anim') && x.id === 'v');
      expect(first).toBeGreaterThanOrEqual(0);
      expect(react).toBeGreaterThan(first);
      expect(e.memory.memoryOf('v').some((x) => x.kind === d.id && x.who === 'player')).toBe(true);
    });
  }

  it('spanking the baby is a cartoon pat on the nappy, and it wails; tickling it makes it giggle, and it likes that', () => {
    const e = world(thing('v', 'baby', [0, 0, 4.6]));
    e.world.player.pos = [0, 0, 6];
    const take = (id: string) => {
      for (let n = 0; n < 40; n++) {
        e.world.get('v')!.state.pranked = n;
        const m = mischiefFor(e, undefined, e.world.get('v'));
        if (m?.id === id) return m;
      }
      throw new Error(id);
    };
    const run = (id: string) => {
      const m = take(id);
      const says: string[] = [];
      const reaches: string[] = [];
      const off = e.on((ev) => {
        if (ev.type === 'say' && ev.id === 'v') says.push(ev.text);
        if (ev.type === 'reach' && PLAYER.has(ev.id)) reaches.push(ev.to ?? '');
      });
      const s = e.open(undefined, m.text, { actor: 'player', verb: 'command' });
      for (const st of m.steps) e.append(s, st);
      e.seal(s);
      settle(e, 30);
      off?.();
      return { m, says, reaches };
    };
    const spank = run('baby_spank');
    expect(spank.m.label).toBe('Spank baby');
    expect(spank.reaches.some((r) => /hip/.test(r))).toBe(true);
    expect(spank.says.join(' ')).toMatch(/WAA/);
    const tickle = run('tickle');
    expect(tickle.says.join(' ')).toMatch(/Hee|haha|giggle/i);
    // a tickle is a happy memory: it does not hold it against the player
    expect(e.memory.memoryOf('v').find((x) => x.kind === 'tickle')!.v).toBeGreaterThan(0);
  });
});
