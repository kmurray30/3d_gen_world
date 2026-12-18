/**
 * Universal rule 15 (docs/universal-rules.md): things react to what is done to them by what they are made of, and the
 * result lasts ("a phone in the microwave sparks, chars and stops working"). The sweep puts every demo word (and the
 * catalog's egg, popcorn and marshmallow, whose classes the demo lacks) through every appliance in the demo, by
 * what each appliance emits (a microwave's waves, a toaster's hot and live slots, a fridge's cold, a puddle's
 * water), and checks the process table (sim/appliances.ts): a visible effect, the lasting state, and that the state
 * changes what the thing's buttons offer. Then the states survive a save and load and a replay gives the same digest.
 */
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { demoWords } from '../../src/shared/demo-world';
import { figureFor } from '../../src/shared/figure/items';
import { entityProps } from '../../src/shared/props/figureProps';
import { PROCESS_TABLE, contentClass, outOfOrder, type ContentClass, type Process } from '../../src/shared/sim/appliances';
import type { Step2 } from '../../src/shared/program/schema';
import type { World } from '../../src/shared/types';
import { run, settle, thing, world } from './program-helpers';

/** Classes the demo has no word for, from the catalog. */
const EXTRA = ['egg', 'popcorn', 'marshmallow'];

/** The demo's small things (what goes in an appliance), and the extras. */
function words(): string[] {
  const out = new Set<string>();
  for (const w of [...demoWords(), ...EXTRA]) {
    if (!figureFor(w)) continue;
    const p = entityProps(thing('q', w));
    if (p?.flags.includes('holdable') || p?.flags.includes('alive')) out.add(w);
  }
  return [...out].sort();
}

interface Seen {
  fx: Set<string>;
  said: number;
  ids: string[];
}
function watch(e: Engine, ids: string[]): Seen {
  const s: Seen = { fx: new Set(), said: 0, ids };
  e.on((ev: EngineEvent) => {
    const id = (ev as { id?: string }).id;
    if (ev.type === 'effect' && id && s.ids.includes(id)) s.fx.add(ev.name);
    if (ev.type === 'say' && (!id || s.ids.includes(id))) s.said++;
  });
  return s;
}
function command(e: Engine, steps: Step2[]): void {
  const s = e.open(undefined, 'sweep', { actor: 'player', verb: 'command' });
  for (const st of steps) e.append(s, st);
  e.seal(s);
  settle(e, 30);
}
/** Every button label for the thing: looked at with empty hands, and held (looking at nothing). */
function buttons(e: Engine, id: string): string[] {
  const out = Object.values(planActions(e, id)).map((a) => a!.label);
  if (e.world.player.held !== id && !e.world.get(id)?.parent) {
    e.hold(id);
    run(e, 0.3);
  }
  if (e.world.player.held === id) out.push(...Object.values(planActions(e, null)).map((a) => a!.label));
  return out;
}
const DEVICE_LABEL = /^(Call|Take a photo|Play music|Record|Film|Start|Make toast|Turn on|Read|Drink)/;

interface Row {
  proc: Process;
  appliance: string;
  word: string;
  cls: ContentClass;
  went: boolean;
  states: string[];
  fx: string[];
  ok: boolean;
  why?: string;
  buttons?: string;
}
const rows: Row[] = [];

/** One run: put the word in (or at) the appliance and run it. */
function trial(proc: Process, word: string): Row {
  const appliance = proc === 'radiate' ? 'microwave' : proc === 'heat' || proc === 'shock' ? 'toaster' : proc === 'cold' ? 'refrigerator' : 'puddle';
  const make = () => {
    const e = world(thing('x', word, [0.5, 0, 5.2]), thing('a', appliance, proc === 'wet' ? [0, 0, 3] : [0, 0.8, 4.2]), thing('m', 'man', [1.1, 0, 4.4]));
    e.world.player.pos = [0, 0, 5.4];
    return e;
  };
  // what its buttons offered before (on a world of its own)
  const before = buttons(make(), 'x');
  const e = make();
  const p = entityProps(e.world.get('x')!);
  const cls = contentClass(p);
  const seen = watch(e, ['x', 'a', 'player', 'm']);
  let xid = 'x';
  if (proc === 'wet') {
    e.world.get('x')!.pos = [0, 0, 3];
    run(e, 4);
  } else {
    command(e, [{ op: 'call', verb: 'insert', roles: { self: 'a', item: 'x' } }]);
    // (a unit goes in as a thing of its own: a sheet of the paper, a slice of the cheese)
    const inside = e.world.list().find((c) => c.parent === 'a' && c.anchor !== '@top' && c.id !== 'm');
    if (!inside) return { proc, appliance, word, cls, went: false, states: [], fx: [], ok: true };
    xid = inside.id;
    seen.ids.push(xid);
    // (a living thing is not shut in for you: the player shuts the fridge on it; engine/contain.ts)
    if (proc === 'cold' && cls === 'alive') command(e, [{ op: 'call', verb: 'close', roles: { self: 'player', target: 'a' } }]);
    if (proc === 'radiate') command(e, [{ op: 'call', verb: 'cook', roles: { self: 'a' } }]);
    if (proc === 'heat') command(e, [{ op: 'call', verb: 'toast', roles: { self: 'a' } }]);
    run(e, proc === 'cold' ? 20 : 1);
  }
  const x = e.world.get(xid);
  const states = x ? Object.entries(x.state).filter(([, v]) => v === true).map(([k]) => k) : ['(gone)'];
  const t = PROCESS_TABLE[proc][cls];
  const row: Row = { proc, appliance, word, cls, went: true, states, fx: [...seen.fx], ok: true };
  if (!t) return row;
  const fail = (why: string) => Object.assign(row, { ok: false, why });
  // the lasting state (burning things may already be ash; paper is what goes soggy)
  const expect = cls === 'flammable' && proc === 'wet' && p?.mat !== 'paper' ? [] : t.expect;
  const burns = expect.includes('on_fire') && (!x || x.state.burnt === true || x.state.on_fire === true);
  // (a slot pops out what heat does nothing to: the kernel's `inert`, a visible hop)
  const popped = proc === 'heat' && !!x && x.parent !== 'a';
  if (expect.length && !burns && !popped && !expect.some((k) => x?.state[k] === true)) fail(`no lasting ${expect.join('/')}`);
  // a visible effect
  if (t.shows === 'move' && x?.parent === 'a') fail('stayed in');
  if (t.shows !== 'move' && t.shows !== 'none' && t.shows !== 'line' && !seen.fx.has(t.shows) && !(proc === 'heat' && seen.fx.size)) fail(`no ${t.shows}`);
  if (t.shows === 'line' && !seen.said) fail('nothing said');
  // a live slot zaps whoever is nearest
  if (proc === 'shock' && e.world.get('m')?.state.frazzled !== true && !seen.said) fail('nobody zapped');
  // what it no longer does: its buttons say so
  if (x && !x.parent) {
    const after = buttons(e, xid);
    const dead = ['phone', 'photograph', 'record', 'play_music', 'read', 'drink', 'poke'].some((v) => outOfOrder(x, p, v));
    if (dead && before.some((l) => DEVICE_LABEL.test(l) && after.includes(l))) fail(`buttons unchanged: ${after.join(', ')}`);
    if (dead) row.buttons = after.filter((l) => l.startsWith('Try to')).join(', ') || '(device buttons gone)';
  } else if (x?.parent === 'a') {
    e.hold(xid);
    run(e, 0.3);
    if (e.world.player.held === xid) {
      const after = buttons(e, xid);
      const dead = ['phone', 'photograph', 'record', 'play_music', 'read', 'drink'].some((v) => outOfOrder(x, p, v));
      if (dead && before.some((l) => DEVICE_LABEL.test(l) && after.includes(l))) fail(`buttons unchanged: ${after.join(', ')}`);
      if (dead) row.buttons = after.filter((l) => l.startsWith('Try to')).join(', ') || '(device buttons gone)';
    }
  }
  return row;
}

describe('appliances act on their contents by what they are made of (rule 15)', () => {
  const list = words();
  for (const proc of ['radiate', 'heat', 'shock', 'cold', 'wet'] as Process[]) {
    it(`${proc}: every demo word in it shows the table's effect and keeps its state`, () => {
      const out = list.map((w) => trial(proc, w));
      rows.push(...out);
      const bad = out.filter((r) => !r.ok).map((r) => `${r.word} (${r.cls}): ${r.why} [${r.states.join(',')}] fx ${r.fx.join(',')}`);
      expect(bad).toEqual([]);
      // and every class the table names for it came up at least once
      const classes = new Set(out.filter((r) => r.went).map((r) => r.cls));
      const named = Object.keys(PROCESS_TABLE[proc]).filter((c) => PROCESS_TABLE[proc][c as ContentClass]!.expect.length);
      expect(named.filter((c) => !classes.has(c as ContentClass) && !(proc === 'heat' && c === 'electronic'))).toEqual([]);
    });
  }

  it('writes the audit (when asked)', () => {
    const at = process.env.APPLIANCE_AUDIT;
    if (!at) return;
    const lines = ['| process | appliance | word | class | in | lasting states | effects | buttons after |', '|---|---|---|---|---|---|---|---|'];
    for (const r of rows) lines.push(`| ${r.proc} | ${r.appliance} | ${r.word} | ${r.cls} | ${r.went ? 'yes' : 'no fit'} | ${r.states.join(', ')} | ${r.fx.join(', ')} | ${r.buttons ?? ''} |`);
    writeFileSync(at, lines.join('\n') + '\n');
  });

  it('the phone: sparks in the microwave, comes out charred and dead, and its call fizzles; through a save and load', () => {
    const e = world(thing('ph', 'smart phone', [0.5, 0, 5.2]), thing('mw', 'microwave', [0, 0.8, 4.2]), thing('m', 'man', [2, 0, 5]));
    e.world.player.pos = [0, 0, 5.4];
    const seen = watch(e, ['ph']);
    const said: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say') said.push(ev.text);
    });
    e.hold('ph');
    run(e, 0.3);
    expect(planActions(e, 'm').use.label).toBe('Call man');
    runAction(e, planActions(e, 'mw').use.run!);
    settle(e, 10);
    expect(planActions(e, 'mw').interact.label).toBe('Start microwave');
    runAction(e, planActions(e, 'mw').interact.run!);
    settle(e, 10);
    expect(seen.fx.has('sparks')).toBe(true);
    expect(seen.fx.has('smoke')).toBe(true);
    const ph = e.world.get('ph')!;
    expect(ph.state).toMatchObject({ broken: true, charred: true });
    expect(ph.sim?.char ?? 0).toBeGreaterThan(0.3);
    // taken out first, then every gadget button is only a try, and it fails with a bonk
    expect(planActions(e, 'mw').hold.label).toBe('Take smart phone out of microwave');
    runAction(e, planActions(e, 'mw').hold.run!);
    run(e, 0.5);
    const labels = [...Object.values(planActions(e, null)), ...Object.values(planActions(e, 'm'))].map((a) => a.label);
    expect(labels).toContain('Try to call man');
    expect(labels).toContain('Try to play music');
    expect(labels).not.toContain('Call man');
    said.length = 0;
    runAction(e, planActions(e, 'm').use.run!);
    settle(e, 10);
    expect(said.some((t) => /dead/.test(t))).toBe(true);
    // nobody came over: the call never went through
    expect(e.world.get('m')!.pos).toEqual([2, 0, 5]);
    // a typed command fails the same way
    said.length = 0;
    command(e, [{ op: 'call', verb: 'phone', roles: { self: 'ph', target: 'm' } }]);
    expect(said.some((t) => /dead/.test(t))).toBe(true);
    // saved and loaded: still broken, charred and dead on the buttons
    const saved = JSON.parse(JSON.stringify(e.world.toWorld())) as World;
    const again = new Engine(saved);
    again.fixedStep = true;
    again.idle.enabled = false;
    expect(again.world.get('ph')!.state).toMatchObject({ broken: true, charred: true });
    expect(Object.values(planActions(again, 'm')).map((a) => a.label)).toContain('Try to call man');
  });

  it('a microwaved phone replays to the same digest', () => {
    const base = (): World => ({ slug: 'r', rev: 1, player: { pos: [0, 0, 5.4], yaw: 0, pitch: 0 }, entities: [thing('ph', 'smart phone', [0.5, 0, 5.2]), thing('mw', 'microwave', [0, 0.8, 4.2]), thing('f', 'fork', [-0.5, 0, 5.2]), thing('t', 'toaster', [-0.6, 0.8, 4.4])], createdAt: 0, seed: 3 });
    const e = new Engine(base());
    e.fixedStep = true;
    e.idle.enabled = false;
    e.startLog(new CommandLog());
    e.hold('ph');
    run(e, 0.3);
    runAction(e, planActions(e, 'mw').use.run!);
    settle(e, 10);
    runAction(e, planActions(e, 'mw').interact.run!);
    settle(e, 10);
    e.hold('f');
    run(e, 0.3);
    runAction(e, planActions(e, 't').use!.run!);
    settle(e, 10);
    run(e, 1);
    expect(e.world.get('ph')!.state.broken).toBe(true);
    expect(e.world.get('f')!.state.charred).toBe(true);
    const r = replay(base(), e.log!, { idle: false });
    expect(digest(r.world)).toBe(digest(e.world));
  });

  it('lasting states fade or stay as they should: hot and cold fade, frozen thaws, broken and charred stay', () => {
    const e = world(thing('c', 'milk', [0.5, 0, 5.2]), thing('ph', 'smart phone', [0.8, 0, 5.2]));
    const c = e.world.get('c')!;
    c.sim = { temp: 95 };
    run(e, 0.5);
    expect(c.state.hot).toBe(true);
    run(e, 5);
    expect(c.state.hot).toBe(true);
    run(e, 40);
    expect(c.state.hot).not.toBe(true);
    c.sim = { temp: -5, frost: 1 };
    c.state.frozen = true;
    run(e, 0.5);
    expect(outOfOrder(c, entityProps(c), 'drink')?.state).toBe('frozen');
    run(e, 60);
    expect(c.state.frozen).toBe(false);
    const ph = e.world.get('ph')!;
    ph.state.broken = true;
    ph.state.charred = true;
    run(e, 60);
    expect(ph.state).toMatchObject({ broken: true, charred: true });
  });
});
