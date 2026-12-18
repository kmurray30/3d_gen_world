/**
 * The action buttons, swept over the whole Phase 1 demo (universal rules 18, 19 and 21), empty-handed, holding a
 * sword and holding a cup:
 *
 *  - rule 21: each of the five buttons is always there, in the same place, and only ever carries its own kind of
 *    action (player-actions.ts `SLOT_DOES`): the kind each action is made with, and the kind its run really is
 *    (worked out here from what it does, not from what it says it is), both fit the slot;
 *  - rule 18: no action uses a thing as a tool unless that thing is held: nothing offered on a thing only looked at
 *    has it fill a verb's `item` or `tool` role, work as a gadget, or do its hand-tool mischief (tool.ts);
 *  - rule 19: what is put down, thrown, poured and put in lands at the point looked at: on a table (the demo's
 *    built one and a drawn one), a shelf, a dresser and the floor, kept on the surface and clear of what stands
 *    there, and the same in a replay.
 */
import { describe, expect, it } from 'vitest';
import { demoEngine, demoTargets, demoWorldOnce, standBefore } from '../../scripts/lib/animated';
import { SLOT_DOES, planActions, runAction, type ActionDoes, type ActionPlan, type ActionSlot, type PlannedAction } from '../../src/shared/engine/player-actions';
import { SLOTS, buttonsOf } from '../../src/client/ui/actions';
import { MISCHIEF, mischiefDefsFor, mischiefFor } from '../../src/shared/program/mischief';
import { TOOL_ROLES, isHandTool, worksInPlace } from '../../src/shared/engine/tool';
import { NOT_OFFERED } from '../../src/shared/engine/offers';
import { lookGround, overTop } from '../../src/shared/engine/aim';
import { REACH_M } from '../../src/shared/engine/body';
import { footprintRadius, renderHeight } from '../../src/shared/engine/sizing';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { getFigure } from '../../src/shared/figure/items';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import type { Step2 } from '../../src/shared/program/schema';
import type { Vec3 } from '../../src/shared/types';
import { run, settle, thing, world } from './program-helpers';

const ORDER: ActionSlot[] = ['hold', 'interact', 'use', 'extra', 'evil'];
/** What the player carries in the sweep: nothing, a weapon, a vessel. */
const HANDS: Array<string | undefined> = [undefined, 'sword', 'cup'];

const idOf = (word: string) => demoWorldOnce().entities.find((x) => x.word === word && !x.parent)!.id;

/** The demo with the player before `target` (or where they start, looking at nothing), carrying `held`. */
function before(target: string | null, held?: string): Engine {
  const e = demoEngine();
  if (target) standBefore(e, target);
  if (held) {
    e.hold(idOf(held));
    for (let i = 0; i < 15; i++) e.step();
  }
  return e;
}

/** Every `call` in a list of steps, however deep. */
function calls(steps: Step2[]): Array<{ verb: string; roles: Record<string, unknown> }> {
  const out: Array<{ verb: string; roles: Record<string, unknown> }> = [];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    if (o.op === 'call' && typeof o.verb === 'string') out.push({ verb: o.verb, roles: (o.roles ?? {}) as Record<string, unknown> });
    Object.values(o).forEach(walk);
  };
  walk(steps);
  return out;
}

/** Whether steps name an id anywhere (as a whole id: `cup_10`, `cup_10@top`, never `cup_100`). */
const names = (steps: Step2[], id: string): boolean => new RegExp(`"${id.replace(/[^\w]/g, '\\$&')}["@%]`).test(JSON.stringify(steps));

/**
 * The kind an action really is, from what its run does (never from its `does`): the hands take a thing, put one
 * down or hand it over; a throw lets go of what is held in flight; steps that work with what is held (or, with
 * something held, on nothing else at all: tipping the empty cup) use it as a tool; anything else is done to or by
 * the thing looked at where it stands. Mischief is what `mischiefFor` picks, step for step.
 */
function really(e: Engine, a: PlannedAction, target: string | null, at?: Vec3): ActionDoes | null {
  const r = a.run;
  if (!r) return null;
  const held = e.world.player.held;
  if (r.kind === 'poke') return 'place';
  if (r.kind === 'hold') return 'hands';
  if (r.kind === 'eat') return 'tool';
  // swinging what is held (engine/swing.ts) is using it
  if (r.kind === 'swing') return 'tool';
  if (r.kind === 'release') return r.how === 'throw' ? 'throw' : r.how === 'eat' ? 'tool' : 'hands';
  const evil = mischiefFor(e, held ? e.world.get(held) : undefined, target ? e.world.get(target) : undefined, at);
  if (evil && JSON.stringify(evil.steps) === JSON.stringify(r.steps)) return 'mischief';
  if (held && calls(r.steps).some((c) => c.verb === 'give' && c.roles.item === held)) return 'hands';
  if (held && names(r.steps, held)) return 'tool';
  if (held && !(target && names(r.steps, target))) return 'tool';
  return 'place';
}

const show = (plan: ActionPlan) => ORDER.map((s) => `${s}=${plan[s].disabled ? `(${plan[s].label})` : plan[s].label}`).join(' | ');

describe('rule 21: every button has a fixed place and a fixed purpose', () => {
  it('the bar is five buttons in one order, with the keys they always had', () => {
    expect(SLOTS.map((s) => `${s.slot}:${s.key}`)).toEqual(['evil:Z', 'use:G', 'extra:X', 'interact:F', 'hold:Q']);
    expect(SLOT_DOES).toEqual({ hold: ['hands'], interact: ['place'], use: ['tool'], extra: ['throw', 'place'], evil: ['mischief'] });
  });

  for (const held of HANDS) {
    it(`every demo thing, ${held ? `holding a ${held}` : 'empty-handed'}: each slot is there and carries only its kind`, () => {
      const bad: string[] = [];
      let seen = 0;
      const live = new Set<ActionSlot>();
      for (const t of [...demoTargets(), { id: '', word: '(nothing)' }]) {
        if (held && t.id === idOf(held)) continue;
        const e = before(t.id || null, held);
        const plan = planActions(e, t.id || null);
        const where = `${t.word}${held ? ` (holding ${held})` : ''}`;
        seen++;
        // all five, always: nothing hidden, nothing reshuffled (the bar shows exactly these)
        if (Object.keys(plan).sort().join() !== [...ORDER].sort().join()) bad.push(`${where}: slots ${Object.keys(plan).join()}`);
        if (Object.keys(buttonsOf(plan)).length !== 5) bad.push(`${where}: the bar would not show five`);
        for (const slot of ORDER) {
          const a = plan[slot];
          if (!a || !a.label) {
            bad.push(`${where}: ${slot} is missing`);
            continue;
          }
          if (!!a.disabled === !!a.run) bad.push(`${where}: ${slot} "${a.label}" is ${a.disabled ? 'greyed out but runs' : 'live with nothing to run'}`);
          if (a.idle && !a.disabled) bad.push(`${where}: ${slot} "${a.label}" is idle but live`);
          if (!SLOT_DOES[slot].includes(a.does)) bad.push(`${where}: ${slot} "${a.label}" is made as ${a.does}`);
          const is = really(e, a, t.id || null);
          if (is && !SLOT_DOES[slot].includes(is)) bad.push(`${where}: ${slot} "${a.label}" really is ${is}`);
          if (a.run) live.add(slot);
          // with empty hands nothing is used and nothing thrown; with full hands the throw button only throws
          if (!held && slot === 'use' && a.run) bad.push(`${where}: use "${a.label}" with empty hands`);
          if (!held && slot === 'extra' && is === 'throw') bad.push(`${where}: a throw with empty hands`);
          if (held && slot === 'extra' && a.run && is !== 'throw') bad.push(`${where}: extra "${a.label}" is not a throw while holding`);
          if (held && slot === 'hold' && a.run && a.run.kind === 'hold') bad.push(`${where}: hold "${a.label}" picks up with full hands`);
        }
      }
      expect(bad).toEqual([]);
      expect(seen).toBeGreaterThan(90);
      // the sweep is not vacuous: every slot was live somewhere (but use, with empty hands)
      expect([...live].sort()).toEqual((held ? ORDER : ORDER.filter((s) => s !== 'use')).slice().sort());
    }, 120000);
  }

  it('the layout never jumps: looking from thing to thing, picking up and putting down, the same five keys', () => {
    const e = before(idOf('toaster'));
    const keys = (p: ActionPlan) => Object.keys(buttonsOf(p)).join();
    const all = keys(planActions(e, null));
    for (const id of [idOf('toaster'), idOf('man'), idOf('chair'), null, idOf('car')]) expect(keys(planActions(e, id))).toBe(all);
    e.hold(idOf('cup'));
    run(e, 0.5);
    for (const id of [idOf('toaster'), idOf('man'), idOf('chair'), null, idOf('car')]) expect(keys(planActions(e, id))).toBe(all);
    // nothing to do is greyed out, saying what the button is for
    const idle = planActions(before(null), null);
    expect(show(idle)).toBe('hold=(Pick up) | interact=(Interact) | use=(Use) | extra=(Throw) | evil=(Mischief)');
    expect(Object.values(idle).every((a) => a.idle && a.disabled && !a.run)).toBe(true);
  });

  it('riding, the one live button gets off, where a thing\u2019s own act always is', () => {
    const e = before(idOf('horse'));
    const ride = planActions(e, idOf('horse')).interact;
    expect(ride.label).toBe('Ride horse');
    runAction(e, ride.run!);
    for (let t = 0; t < 10 && !e.mount; t += 0.1) run(e, 0.1);
    expect(e.mount?.id).toBe(idOf('horse'));
    const plan = planActions(e, null);
    expect(plan.interact.label).toBe('Get off horse');
    expect(ORDER.filter((s) => s !== 'interact').every((s) => plan[s].disabled)).toBe(true);
  });
});

describe('rule 18: a thing is used as a tool only while it is held', () => {
  /** Why an action offered on `target` (only looked at) uses it as a tool, or null. */
  function toolUse(e: Engine, a: PlannedAction, target: string): string | null {
    const x = e.world.get(target)!;
    const r = a.run;
    if (!r) return null;
    if (r.kind === 'eat') return 'eats it off where it lies';
    if (r.kind !== 'steps') return null;
    for (const c of calls(r.steps)) {
      for (const [role, id] of Object.entries(c.roles)) {
        // picking up is the hands' own (and is no `call` on a button); anything else with it as the item or tool
        if (id === target && TOOL_ROLES.has(role) && c.verb !== 'pick_up') return `${c.verb} has it as the ${role}`;
      }
      // working as a gadget or a tool of its own accord (a call, a photo, a pull, a swing) where it lies
      if (c.roles.self === target && NOT_OFFERED.has(c.verb) && isHandTool(e, x)) return `${c.verb} works it where it lies`;
    }
    return null;
  }

  it('every demo thing looked at (empty-handed, holding a sword, holding a cup): no tool act of it is offered', () => {
    const bad: string[] = [];
    let handTools = 0;
    for (const held of HANDS) {
      for (const t of demoTargets()) {
        if (held && t.id === idOf(held)) continue;
        const e = before(t.id, held);
        const x = e.world.get(t.id)!;
        const plan = planActions(e, t.id);
        const tool = isHandTool(e, x);
        if (tool && !held) handTools++;
        for (const slot of ORDER) {
          const why = toolUse(e, plan[slot], t.id);
          if (why) bad.push(`${t.word}${held ? ` (holding ${held})` : ''}: ${slot} "${plan[slot].label}": ${why}`);
        }
        // its own mischief (blown, spat, shone, lit with) is a hand-tool act too
        const own = new Set(mischiefDefsFor(x).map((d) => d.id));
        const m = mischiefFor(e, held ? e.world.get(e.world.player.held!) : undefined, x);
        if (tool && m && own.has(m.id) && !(held && mischiefDefsFor(e.world.get(e.world.player.held!)!).some((d) => d.id === m.id))) bad.push(`${t.word}: evil "${m.label}" from a hand tool only looked at`);
      }
    }
    expect(bad).toEqual([]);
    expect(handTools).toBeGreaterThan(25);
  }, 120000);

  it('what they are told apart by is read off the thing: carried, not alive, not ridden, no control of its own', () => {
    const e = before(null);
    const tool = (w: string) => isHandTool(e, e.world.get(idOf(w))!);
    // hand tools: used in the hand
    for (const w of ['ash', 'watermelon', 'candle', 'smart phone', 'laptop', 'sword', 'cup', 'magnet', 'paper', 'slice of bread', 'lamp']) expect(tool(w), w).toBe(true);
    // work where they stand: fixed, alive, ridden, or with a lever, a button, a knob or a switch of their own
    for (const w of ['car', 'fountain', 'refrigerator', 'dog', 'man', 'door', 'toaster', 'lever', 'button (mechanical)', 'scooter', 'dolly']) expect(tool(w), w).toBe(false);
    for (const t of demoTargets()) expect(worksInPlace(e, e.world.get(t.id)!)).toBe(!isHandTool(e, e.world.get(t.id)!));
  });

  it('every mischief entry in the catalog: a hand tool does it held and never when only looked at; the rest where they stand', () => {
    const bad: string[] = [];
    let held = 0;
    let inPlace = 0;
    for (const d of MISCHIEF) {
      for (const word of d.words) {
        if (!getFigure(word)) continue;
        const victim = d.victim === 'creature' ? 'dog' : d.victim === 'thing' ? 'chair' : 'woman';
        const e = world(thing('it', word, [1.5, 0, 6]), thing('v', victim, [0, 0, 3]));
        e.world.player.pos = [0, 0, 6];
        const it = e.world.get('it')!;
        const own = new Set(mischiefDefsFor(it).map((x) => x.id));
        const looked = mischiefFor(e, undefined, it);
        if (isHandTool(e, it)) {
          if (looked && own.has(looked.id)) bad.push(`${word}: "${looked.label}" while only looked at`);
          if (!e.hold('it')) continue;
          run(e, 0.1);
          const m = mischiefFor(e, it, e.world.get('v'));
          // (water from a vessel needs water in it; an entry behind another for the same word is not the first pick)
          if (m && own.has(m.id)) held++;
        } else if (d.from !== 'held') {
          if (!looked || !own.has(looked.id)) bad.push(`${word}: works where it stands but offers ${looked ? looked.id : 'nothing'}`);
          else inPlace++;
        }
      }
    }
    expect(bad).toEqual([]);
    expect(held).toBeGreaterThan(30);
    expect(inPlace).toBeGreaterThan(15);
  });

  it('the owner\u2019s examples: ash, a watermelon, a candle, a phone, a sword and food on a table do nothing until held', () => {
    for (const [word, re] of [['ash', /Blow/], ['watermelon', /Spit|Eat/], ['candle', /fire/i], ['smart phone', /Call|photo|music|Prank/i], ['sword', /Swing|Hit/], ['slice of bread', /Eat/], ['cup', /Drink|Pour/], ['magnet', /Pull|Use magnet/], ['paper', /Read/]] as Array<[string, RegExp]>) {
      const e = before(idOf(word));
      const plan = planActions(e, idOf(word));
      expect(Object.values(plan).filter((a) => a.run && re.test(a.label)).map((a) => a.label), word).toEqual([]);
      expect(plan.hold.label, word).toBe(`Pick up ${word}`);
      expect(plan.use.disabled, word).toBe(true);
    }
    // held, each does what it is for: by itself, or on the man looked at
    const uses = (word: string) => {
      const e = before(idOf('man'), word);
      return [planActions(e, null).use.label, planActions(e, idOf('man')).use.label, planActions(e, idOf('man')).evil.label];
    };
    expect(uses('watermelon')).toEqual(['Eat watermelon', 'Feed watermelon to man', 'Spit seeds at man']);
    expect(uses('ash')[2]).toBe('Blow ash in man\u2019s face');
    expect(uses('smart phone').slice(0, 2)).toEqual(['Play music', 'Call man']);
    expect(uses('paper')[0]).toBe('Read paper');
    // what works where it stands still does, only looked at: a lamp switches, a door opens; a dog is never set on
    // anyone (universal rule 23): the player does something to it themselves
    const at = (word: string) => planActions(before(idOf(word)), idOf(word));
    expect(at('lamp').interact.label).toMatch(/^Turn (on|off) lamp$/);
    expect(at('door').interact.label).toBe('Open door');
    expect(at('toaster').interact.label).toBe('Make toast');
    expect(at('dog').evil.label).not.toMatch(/^Set the dog on /);
    expect(at('dog').evil.label).toMatch(/dog/);
    expect(at('car').evil.label).toMatch(/^Honk at /);
  });
});

describe('rule 19: whatever is aimed goes where the player looks', () => {
  const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
  /** A room: a drawn table, a bookcase (a shelf: its top is above the player's eyes), a dresser, and things to carry. */
  function room(): Engine {
    const e = world(
      thing('table', 'table', [0, 0, 3]),
      thing('shelf', 'bookcase', [3, 0, 4]),
      thing('dresser', 'dresser', [-3, 0, 4]),
      thing('sword', 'sword', [0.5, 0, 5.4]),
      thing('cup', 'cup', [-0.5, 0, 5.4]),
      thing('ball', 'tennis ball', [0.9, 0, 5.4]),
      thing('man', 'man', [0, 0, 0]),
    );
    e.world.player.pos = [0, 0, 5];
    return e;
  }
  const take = (e: Engine, id: string) => {
    expect(e.hold(id)).toBe(true);
    run(e, 0.5);
  };
  /** Points over a thing's top, as shares of its half extents from its middle. */
  const pointsOn = (e: Engine, id: string, y: number, shares: Array<[number, number]>): Vec3[] => {
    const x = e.world.get(id)!;
    const f = getFigure(x.word)!;
    const p = e.world.worldPos(x);
    return shares.map(([u, v]) => [p[0] + u * f.halfW * x.scale, y, p[2] + v * f.halfD * x.scale] as Vec3);
  };
  const SHARES: Array<[number, number]> = [[0, 0], [0.6, 0.4], [-0.7, -0.5], [0.75, -0.3], [-0.4, 0.6]];

  for (const [host, y, label] of [['table', 0.76, 'Put {x} on table'], ['dresser', 0.97, 'Put {x} on dresser'], ['shelf', 1.8, 'Put {x} on bookcase']] as Array<[string, number, string]>) {
    it(`put down on the ${host}: a sword and a cup stand at each point looked at on its top`, () => {
      for (const item of ['sword', 'cup']) {
        for (const at of pointsOn(room(), host, y, host === 'shelf' ? SHARES.map(([u, v]) => [u * 0.6, v * 0.3] as [number, number]) : SHARES)) {
          const e = room();
          // close enough to reach whichever it is
          const hp = e.world.worldPos(e.world.get(host)!);
          e.world.player.pos = [hp[0], 0, hp[2] + 1.6];
          take(e, item);
          const a = planActions(e, host, at).hold;
          expect(a.label).toBe(label.replace('{x}', item));
          runAction(e, a.run!);
          settle(e, 5);
          run(e, 0.5);
          const x = e.world.get(item)!;
          const p = e.world.worldPos(x);
          expect(x.parent, `${item} on ${host}`).toBe(host);
          expect(e.world.player.held).toBeUndefined();
          // where they looked: within a hand's breadth (a long thing keeps its middle off the very edge)
          expect(flat(p, at), `${item} at ${at.map((v) => v.toFixed(2)).join()} on ${host}`).toBeLessThan(0.12);
          expect(overTop(e.world, e.world.get(host)!, p[0], p[2])).toBe(true);
          expect(Math.abs(p[1] - y)).toBeLessThan(0.06);
        }
      }
    });
  }

  it('the demo\u2019s built table: things stand where they are looked at, nudged clear of what stands there already', () => {
    const e = before(idOf('toaster'), 'sword');
    // (the demo's things stand on its tables without being attached to them)
    const tq = e.world.worldPos(e.world.get(idOf('toaster'))!);
    const table = e.world.list().find((x) => x.word === 'table' && !!x.structure && overTop(e.world, x, tq[0], tq[2]))!;
    expect(table.structure).toBeDefined();
    // a free point on the top, a hand's breadth in front of the toaster
    const tp = e.world.worldPos(e.world.get(idOf('toaster'))!);
    const free: Vec3 = [tp[0], tp[1], tp[2] + 0.28];
    const plan = planActions(e, table.id, free);
    expect(plan.hold.label).toBe('Put sword on table');
    runAction(e, plan.hold.run!);
    run(e, 0.5);
    const sword = e.world.get(idOf('sword'))!;
    expect(sword.parent).toBe(table.id);
    expect(flat(e.world.worldPos(sword), free)).toBeLessThan(0.3);
    expect(overTop(e.world, table, e.world.worldPos(sword)[0], e.world.worldPos(sword)[2])).toBe(true);
    // looking right at the toaster with a cup: not on the toaster, not inside it, but on the table beside it
    e.hold(idOf('cup'));
    run(e, 0.5);
    const onToaster = planActions(e, idOf('toaster'), [tp[0], tp[1] + 0.1, tp[2]]);
    expect(onToaster.hold.label).toBe('Put down cup');
    runAction(e, onToaster.hold.run!);
    settle(e, 5);
    run(e, 0.5);
    const cup = e.world.get(idOf('cup'))!;
    const cp = e.world.worldPos(cup);
    expect(cup.parent).toBe(table.id);
    expect(flat(cp, tp)).toBeLessThan(0.7);
    for (const o of e.world.list()) {
      const q = e.world.worldPos(o);
      if (o.id === cup.id || o.id === table.id || o.hidden || q[1] < 0.5 || !overTop(e.world, table, q[0], q[2])) continue;
      expect(flat(cp, e.world.worldPos(o)), `${o.word} and the cup`).toBeGreaterThanOrEqual((footprintRadius(o) + footprintRadius(cup)) * 0.9 - 1e-6);
    }
  });

  it('a point off the edge, or where something stands: the nearest free spot still on the top', () => {
    const e = room();
    take(e, 'cup');
    const [mid] = pointsOn(e, 'table', 0.76, [[0, 0]]);
    runAction(e, planActions(e, 'table', mid).hold.run!);
    run(e, 0.3);
    // the same point again with the ball: beside the cup, not in it
    take(e, 'ball');
    runAction(e, planActions(e, 'table', mid).hold.run!);
    run(e, 0.3);
    const cup = e.world.worldPos(e.world.get('cup')!);
    const ball = e.world.worldPos(e.world.get('ball')!);
    expect(e.world.get('ball')!.parent).toBe('table');
    expect(flat(ball, cup)).toBeGreaterThanOrEqual((footprintRadius(e.world.get('cup')!) + footprintRadius(e.world.get('ball')!)) * 0.9 - 1e-6);
    expect(flat(ball, mid)).toBeLessThan(0.35);
    // a point 30 cm past the table's edge: on the top, at the edge nearest it
    take(e, 'sword');
    const [off] = pointsOn(e, 'table', 0.76, [[1.4, 0]]);
    runAction(e, planActions(e, 'table', off).hold.run!);
    run(e, 0.3);
    const sword = e.world.worldPos(e.world.get('sword')!);
    expect(e.world.get('sword')!.parent).toBe('table');
    expect(overTop(e.world, e.world.get('table')!, sword[0], sword[2])).toBe(true);
    expect(flat(sword, off)).toBeLessThan(0.6);
  });

  it('put down on the floor: at the point looked at, by the crosshair\u2019s point or by where the eyes meet the ground', () => {
    for (const item of ['sword', 'cup']) {
      for (const [pitch, yaw] of [[-0.6, 0.9], [-0.9, -0.7], [-0.45, 2.2], [0, 1.2]]) {
        const e = room();
        take(e, item);
        e.world.player.yaw = yaw;
        e.world.player.pitch = pitch;
        run(e, 0.2);
        const want = lookGround(e.world, REACH_M);
        const a = planActions(e, null).hold;
        expect(a.label).toBe(`Put down ${item}`);
        runAction(e, a.run!);
        settle(e, 5);
        run(e, 0.5);
        const x = e.world.get(item)!;
        expect(x.parent).toBeUndefined();
        expect(x.pos[1]).toBeLessThan(0.05);
        expect(flat(x.pos, want), `${item} pitch ${pitch} yaw ${yaw}`).toBeLessThan(0.15);
      }
    }
    // a point the client gives (the floor seen through a far thing's legs) is used as it is, within reach
    const e = room();
    take(e, 'cup');
    const at: Vec3 = [1.5, 0, 6.5];
    expect(e.release('place', undefined, at)).toBe('cup');
    settle(e, 5);
    run(e, 0.5);
    expect(flat(e.world.get('cup')!.pos, at)).toBeLessThan(0.1);
    // and one out of reach is brought back to arm's reach along the line
    take(e, 'cup');
    e.release('place', undefined, [0, 0, 30]);
    settle(e, 5);
    run(e, 0.5);
    expect(flat(e.world.get('cup')!.pos, e.world.player.pos)).toBeLessThanOrEqual(REACH_M + 0.05);
  });

  it('thrown: it flies to the point looked at, on someone (their head, their feet) and on the floor far off', () => {
    /** The nearest the thing's middle gets to a point while it flies. */
    const nearest = (e: Engine, id: string, to: Vec3, seconds: number): number => {
      let best = Infinity;
      for (let t = 0; t < seconds; t += 1 / 30) {
        e.step();
        const x = e.world.get(id);
        if (!x) break;
        const p = e.world.worldPos(x);
        best = Math.min(best, Math.hypot(p[0] - to[0], p[1] + renderHeight(x) / 2 - to[1], p[2] - to[2]));
      }
      return best;
    };
    for (const at of [[0.05, 1.6, 0.1], [-0.1, 0.2, 0.1], [0.1, 1.0, 0.1]] as Vec3[]) {
      const e = room();
      e.world.player.pos = [0, 0, 3.2];
      e.world.get('table')!.pos = [9, 0, 9];
      take(e, 'ball');
      const a = planActions(e, 'man', at).extra;
      expect(a.label).toBe('Throw tennis ball at man');
      expect(a.run).toMatchObject({ kind: 'release', how: 'throw', onto: 'man', at });
      runAction(e, a.run!);
      expect(nearest(e, 'ball', at, 1.2), `at ${at.join()}`).toBeLessThan(0.35);
    }
    // nothing looked at: the way they look; a point on a far wall or floor: to it
    const e = room();
    take(e, 'ball');
    expect(planActions(e, null).extra.label).toBe('Throw tennis ball');
    const far: Vec3 = [4, 0.05, -2];
    e.release('throw', undefined, far);
    expect(nearest(e, 'ball', far, 1.5)).toBeLessThan(0.35);
  });

  it('poured: the stream lands at the point looked at on the thing, and poured out, the puddle where they look', () => {
    const e = room();
    e.world.get('cup')!.state.fill = 1;
    take(e, 'cup');
    const fx: Array<{ id?: string; pos?: Vec3 }> = [];
    e.on((ev: EngineEvent) => {
      if (ev.type === 'effect' && ev.name === 'pour') fx.push({ id: ev.id, pos: ev.pos });
    });
    const [at] = pointsOn(e, 'table', 0.76, [[0.6, -0.4]]);
    const a = planActions(e, 'table', at).use;
    expect(a.label).toBe('Pour water on table');
    expect(a.run).toMatchObject({ kind: 'steps', aim: at });
    runAction(e, a.run!);
    settle(e, 10);
    expect(fx.length).toBe(1);
    expect(fx[0].id).toBe('table');
    expect(flat(fx[0].pos!, at)).toBeLessThan(0.01);
    // poured out with nothing looked at: the puddle is where the eyes meet the ground
    const g = room();
    g.world.get('cup')!.state.fill = 1;
    take(g, 'cup');
    g.world.player.yaw = 1.1;
    g.world.player.pitch = -0.7;
    run(g, 0.2);
    const want = lookGround(g.world, REACH_M);
    const out = planActions(g, null).use;
    expect(out.label).toBe('Pour out cup');
    runAction(g, out.run!);
    settle(g, 10);
    const puddle = g.world.list().find((x) => x.word === 'puddle')!;
    expect(puddle).toBeDefined();
    expect(flat(g.world.worldPos(puddle), want)).toBeLessThan(0.2);
  });

  it('put in an open container: at the side of it looked at, inside its walls', () => {
    const sides: Vec3[] = [];
    for (const dx of [-0.12, 0.12]) {
      const e = world(thing('bucket', 'bucket', [0, 0, 4]), thing('ball', 'tennis ball', [0.6, 0, 5]));
      e.world.player.pos = [0, 0, 5];
      e.hold('ball');
      run(e, 0.5);
      const a = planActions(e, 'bucket', [dx, 0.2, 4]).use;
      expect(a.label).toBe('Put tennis ball in bucket');
      runAction(e, a.run!);
      settle(e, 10);
      const ball = e.world.get('ball')!;
      expect(ball.parent).toBe('bucket');
      const p = e.world.worldPos(ball);
      expect(flat(p, [0, 0, 4])).toBeLessThan(footprintRadius(e.world.get('bucket')!));
      sides.push(p);
    }
    // looked at on its left it lies left of where it lies looked at on its right
    expect(sides[0][0]).toBeLessThanOrEqual(sides[1][0]);
  });

  it('a replay puts everything in the same places: the points are logged with the inputs', () => {
    const live = room();
    live.world.get('cup')!.state.fill = 1;
    const w0 = live.snapshot();
    live.startLog(new CommandLog());
    const [a, b] = pointsOn(live, 'table', 0.76, [[0.6, 0.4], [-0.6, -0.3]]);
    live.hold('sword');
    run(live, 0.5);
    runAction(live, planActions(live, 'table', a).hold.run!);
    run(live, 0.5);
    live.hold('cup');
    run(live, 0.5);
    runAction(live, planActions(live, 'table', b).use.run!);
    run(live, 4);
    runAction(live, planActions(live, 'table', b).hold.run!);
    run(live, 0.5);
    live.hold('ball');
    run(live, 0.5);
    runAction(live, planActions(live, 'man', [0, 1.5, 3]).extra.run!);
    run(live, 3);
    expect(flat(live.world.worldPos(live.world.get('sword')!), a)).toBeLessThan(0.12);
    expect(flat(live.world.worldPos(live.world.get('cup')!), b)).toBeLessThan(0.12);
    const again = replay(w0, live.log!, { idle: false });
    expect(digest(again.world)).toBe(digest(live.world));
    expect(again.world.get('sword')!.pos).toEqual(live.world.get('sword')!.pos);
  });
});
