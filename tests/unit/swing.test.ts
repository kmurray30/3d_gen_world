/**
 * Universal rule 20: anything held can be swung freely, and the swing is physical (engine/swing.ts). One press
 * swings what is held at once where the player faces, nothing targeted; what the arc of the held thing meets reacts
 * by what the two are (cut, knocked out, annoyed, knocked away, broken, a clang), never twice in a swing and never
 * the holder; those hit remember it; a replay of the log does the same.
 */
import { describe, expect, it } from 'vitest';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { SWING_COOLDOWN_S, SweepTask, isEdged, isSoft, planSwing, swingAction, toolSegment } from '../../src/shared/engine/swing';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { actingHands } from '../../src/shared/engine/viewmodel';
import { isDead } from '../../src/shared/engine/death';
import { demoWords } from '../../src/shared/demo-world';
import { getFigure } from '../../src/shared/figure/items';
import type { Entity, World } from '../../src/shared/types';
import type { Step2 } from '../../src/shared/program/schema';
import { run, settle, thing, warnings, world } from './program-helpers';

const events = (e: Engine): EngineEvent[] => {
  const out: EngineEvent[] = [];
  e.on((ev) => out.push(ev));
  return out;
};

/** A world with the player at (0, 0, 5) looking down -z, holding `held` (made beside them). */
function holding(held: string, ...things: Entity[]): Engine {
  const e = world(thing('it', held, [0.4, 0, 4.7]), ...things);
  e.world.player.pos = [0, 0, 5];
  expect(e.hold('it')).toBe(true);
  run(e, 0.5);
  return e;
}

/** Swing once, looking `pitch` radians up (+) or down (-), and let it play out. */
function swing(e: Engine, pitch = 0, seconds = 4): void {
  e.world.player.pitch = pitch;
  expect(e.swing()).toBe(true);
  run(e, seconds);
}

/** The swings' sweeps as they run (what each met). */
function sweeps(e: Engine): SweepTask[] {
  const out: SweepTask[] = [];
  for (const s of e.scheduler.scripts.values()) for (const t of s.running) if (t instanceof SweepTask) out.push(t);
  return out;
}

const MAN = () => thing('m', 'man', [0, 0, 3.9]);
const said = (evs: EngineEvent[], id: string) => evs.filter((x) => x.type === 'say' && x.id === id).map((x) => (x as { text: string }).text);

describe('a free swing', () => {
  it('with nothing in range it just swings: at once, no target, the arm moves, the player stays put, then it is theirs again', () => {
    const e = holding('sword');
    const evs = events(e);
    const at = [...e.world.player.pos];
    expect(e.swing()).toBe(true);
    // their body has the sword in its hand and the arm sweeps: the blade's tip crosses from their right to their left
    const xs: number[] = [];
    let acted = false;
    for (let i = 0; i < 12; i++) {
      e.step();
      const b = e.world.get(PLAYER_BODY)!;
      xs.push(toolSegment(e, b, e.world.get('it')!)!.b[0]);
      acted ||= !!actingHands(b).R;
    }
    expect(Math.max(...xs)).toBeGreaterThan(0.9);
    expect(Math.min(...xs)).toBeLessThan(-0.6);
    // the first-person viewmodel's acting-hand path sees the hand do it
    expect(acted).toBe(true);
    run(e, 2);
    expect(e.world.has(PLAYER_BODY)).toBe(false);
    expect(e.world.player.held).toBe('it');
    expect(e.world.player.pos).toEqual(at);
    expect(evs.some((x) => x.type === 'reach' && x.id === PLAYER_BODY)).toBe(true);
    expect(evs.some((x) => x.type === 'warn')).toBe(false);
    expect(e.world.get('it')!.state).toEqual({});
  });

  it('has a short cooldown, and presses chain into alternating swings; looking down it is a chop', () => {
    const e = holding('sword');
    expect(e.swing()).toBe(true);
    e.step();
    expect(e.swing()).toBe(false);
    run(e, SWING_COOLDOWN_S);
    const body = e.world.get(PLAYER_BODY)!;
    expect(planSwing(body, 0, 0)!.kind).toBe('slash_left');
    expect(planSwing(body, 1, 0)!.kind).toBe('slash_right');
    expect(planSwing(body, 0, -1)!.kind).toBe('chop');
    // the second of a chain goes back the other way: the tip from their left to their right
    expect(e.swing()).toBe(true);
    const xs: number[] = [];
    for (let i = 0; i < 12; i++) {
      e.step();
      xs.push(toolSegment(e, e.world.get(PLAYER_BODY)!, e.world.get('it')!)!.b[0]);
    }
    expect(xs.indexOf(Math.min(...xs))).toBeLessThan(xs.indexOf(Math.max(...xs)));
    run(e, 3);
    expect(e.world.player.held).toBe('it');
    // empty-handed there is nothing to swing
    e.release('drop');
    run(e, 1);
    expect(e.swing()).toBe(false);
    expect(swingAction(e)).toBeNull();
  });

  it('is a logged input: a replay digests the same', () => {
    const w: World = { slug: 'sw', rev: 1, player: { pos: [0, 0, 5], yaw: 0, pitch: 0 }, entities: [thing('it', 'sword', [0.4, 0, 4.7]), MAN(), thing('boy', 'boy', [2.5, 0, 3]), thing('t', 'table', [-1.6, 0, 4.4]), thing('c', 'cup', [0, 0, 0], { parent: 't', anchor: '@top' })], createdAt: 0, seed: 5 };
    const e = new Engine(structuredClone(w));
    e.fixedStep = true;
    e.idle.enabled = false;
    e.startLog(new CommandLog());
    e.hold('it');
    for (let k = 0; k < 15; k++) e.step();
    e.swing();
    for (let k = 0; k < 14; k++) e.step();
    e.movePlayer([0, 0, 5], 1.1, -0.3);
    e.swing([-1.6, 0.8, 4.4]);
    for (let k = 0; k < 300; k++) e.step();
    expect(e.log!.entries.filter((x) => x.type === 'swing').length).toBe(2);
    const want = digest(e.world);
    const r = replay(structuredClone(w), CommandLog.from(JSON.parse(JSON.stringify(e.log))), { idle: false });
    expect(digest(r.world)).toBe(want);
    expect(r.memory.memoryOf('m')).toEqual(e.memory.memoryOf('m'));
  });
});

describe('the arc is physical', () => {
  it('a sword at neck height takes the head off: the victim is dead, and those near react', () => {
    const e = holding('sword', MAN(), thing('boy', 'boy', [2.5, 0, 3]));
    const evs = events(e);
    swing(e, 0, 6);
    const man = e.world.get('m')!;
    expect(man.state.off_head).toBe(true);
    expect(isDead(man)).toBe(true);
    const head = e.world.list().find((x) => x.state.piece_of === 'm')!;
    expect(head.state.piece).toBe('head');
    // the boy saw it: he screams (death.ts), and remembers who did it
    expect(said(evs, 'boy').length).toBeGreaterThan(0);
    expect(e.memory.memoryOf('boy').some((x) => x.kind === 'saw_death' && x.who === 'player')).toBe(true);
    // dead is dead: nothing the swing did undoes itself
    run(e, 5);
    expect(isDead(e.world.get('m'))).toBe(true);
  });

  it('at arm height it takes the arm, not the head: he lives, hurt, and remembers', () => {
    const e = holding('sword', MAN(), thing('boy', 'boy', [2.5, 0, 3]));
    const evs = events(e);
    swing(e, -0.25, 6);
    const man = e.world.get('m')!;
    const off = Object.keys(man.state).filter((k) => k.startsWith('off_'));
    expect(off).toEqual(['off_armL']);
    expect(isDead(man)).toBe(false);
    expect(said(evs, 'm').length).toBeGreaterThan(0);
    expect(said(evs, 'boy').length).toBeGreaterThan(0);
    const mem = e.memory.memoryOf('m');
    expect(mem.some((x) => x.who === 'player' && x.kind === 'strike' && /hit me/.test(x.text))).toBe(true);
    expect(e.memory.feelingAbout('m', 'player').grudge).toBe(true);
  });

  it('a hammer knocks out and never cuts, however it lands', () => {
    for (const pitch of [0, -0.25]) {
      const e = holding('hammer', thing('m', 'man', [0, 0, 4.3]));
      expect(isEdged(e, e.world.get('it')!)).toBe(false);
      swing(e, pitch, 5);
      const man = e.world.get('m')!;
      expect(Object.keys(man.state).filter((k) => k.startsWith('off_'))).toEqual([]);
      expect(man.state.knocked_out).toBe(true);
      expect(isDead(man)).toBe(false);
      expect(e.memory.memoryOf('m').some((x) => x.who === 'player')).toBe(true);
    }
  });

  it('a soft thing only annoys: nobody is hurt, cut or knocked out', () => {
    const e = holding('teddy bear', thing('m', 'man', [0, 0, 4.3]));
    expect(isSoft(e, e.world.get('it')!)).toBe(true);
    const evs = events(e);
    swing(e, 0, 5);
    const man = e.world.get('m')!;
    expect(man.state.knocked_out).toBeUndefined();
    expect(Object.keys(man.state).filter((k) => k.startsWith('off_'))).toEqual([]);
    expect(man.state.expression).toBe('angry');
    expect(said(evs, 'm').length).toBe(1);
    expect(e.memory.memoryOf('m').some((x) => x.who === 'player' && x.kind === 'strike')).toBe(true);
  });

  it('a cup on a table is batted off it and lands away along the swing', () => {
    const e = holding('sword', thing('t', 'table', [0, 0, 3.8]), thing('c', 'cup', [0, 0, 0], { parent: 't', anchor: '@top' }));
    const from = e.world.worldPos(e.world.get('c')!);
    // looking at the cup: the swing passes through its height (right to left: toward -x)
    const a = planActions(e, 'c').use!;
    expect(a.label).toBe('Swing sword');
    runAction(e, a.run!);
    run(e, 4);
    const cup = e.world.get('c')!;
    const at = e.world.worldPos(cup);
    expect(cup.parent).toBeUndefined();
    expect(at[0]).toBeLessThan(from[0] - 0.8);
    expect(at[1]).toBeLessThan(0.05);
    // the table stopped nothing and lost nothing else
    expect(e.world.get('t')!.pos).toEqual([0, 0, 3.8]);
  });

  it('a breakable thing breaks under something hard, and not under something soft', () => {
    // a vase on a table, too heavy to be batted off it
    const vase = () => [thing('t', 'table', [0, 0, 3.9]), thing('v', 'vase', [0, 0, 0.45], { parent: 't', anchor: '@top' })];
    const hard = holding('hammer', ...vase());
    const evs = events(hard);
    expect(hard.swing([0, 0.9, 4.35])).toBe(true);
    run(hard, 3);
    expect(hard.world.has('v')).toBe(false);
    expect(hard.world.has('t')).toBe(true);
    expect(evs.some((x) => x.type === 'stateChange' && x.id === 'v' && x.key === 'broken')).toBe(true);
    const softly = holding('teddy bear', ...vase());
    softly.swing([0, 0.9, 4.35]);
    const met = sweeps(softly)[0];
    run(softly, 3);
    expect(met.met.map((x) => x.id)).toContain('v');
    expect(softly.world.get('v')!.state.broken).toBeUndefined();
  });

  it('something heavy stops the swing with a clang and sparks, and the arm rebounds; a wall too', () => {
    for (const word of ['anvil', 'wall']) {
      const e = holding('sword', thing('a', word, [0, 0, 3.9]));
      const evs = events(e);
      // looking at it: the swing passes through where they look
      expect(e.swing([0, 0.7, 3.9])).toBe(true);
      const xs: number[] = [];
      for (let i = 0; i < 20; i++) {
        e.step();
        const b = e.world.get(PLAYER_BODY);
        if (b) xs.push(toolSegment(e, b, e.world.get('it')!)!.b[0]);
      }
      run(e, 3);
      expect(said(evs, 'a'), word).toEqual(['CLANG!']);
      expect(evs.some((x) => x.type === 'effect' && x.name === 'sparks'), word).toBe(true);
      // stopped on it: the blade never got across to their left, and came back
      expect(Math.min(...xs), word).toBeGreaterThan(-0.45);
      expect(e.world.get('a')!.pos, word).toEqual([0, 0, 3.9]);
      expect(e.world.player.held).toBe('it');
    }
  });

  it('nothing is met twice in a swing, the holder and what they hold never, and a second swing can meet it again', () => {
    const e = holding('teddy bear', thing('m', 'man', [0, 0, 4.3]), thing('w', 'woman', [-0.6, 0, 4.4]));
    e.swing();
    const task = sweeps(e)[0];
    run(e, 0.6);
    const ids = task.met.map((x) => x.id);
    expect(ids).toContain('m');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(PLAYER_BODY);
    expect(ids).not.toContain('it');
    run(e, 4);
    const n = e.memory.memoryOf('m').find((x) => x.who === 'player' && x.kind === 'strike')!.n;
    swing(e, 0, 4);
    expect(e.memory.memoryOf('m').find((x) => x.who === 'player' && x.kind === 'strike')!.n).toBe(n + 1);
  });

  it('a full bucket swung spills; a held breakable thing breaks on what stops it', () => {
    const e = holding('bucket');
    e.world.get('it')!.state.fill = 1;
    swing(e, 0, 3);
    expect(e.world.get('it')!.state.fill).toBe(0);
    expect(e.world.list().some((x) => x.word === 'puddle')).toBe(true);
    const b = holding('bottle', thing('a', 'anvil', [0, 0, 4.35]));
    expect(b.swing([0, 0.6, 4.35])).toBe(true);
    const met = sweeps(b)[0];
    run(b, 3);
    expect(met.met.map((x) => x.id)).toEqual(['a']);
    expect(b.world.has('it')).toBe(false);
    expect(b.world.player.held).toBeUndefined();
  });
});

describe('the buttons, and the scripted blow', () => {
  it('"Swing sword" is what use does with a weapon, whatever is looked at; with anything else it is the fallback', () => {
    const e = holding('sword', MAN(), thing('t', 'table', [1.5, 0, 4]));
    expect(planActions(e, null).use?.label).toBe('Swing sword');
    expect(planActions(e, 'm').use?.label).toBe('Swing sword');
    expect(planActions(e, 't').use?.label).toBe('Swing sword');
    expect(Object.values(planActions(e, 'm')).some((a) => /^Hit /.test(a!.label))).toBe(false);
    // mid-swing the button is still the swing (presses chain)
    runAction(e, planActions(e, null).use!.run!);
    run(e, 0.1);
    expect(planActions(e, null).use?.label).toBe('Swing sword');
    // anything else: after what it is for (cheese is eaten), and the default when there is nothing more particular
    const c = holding('cheese');
    expect(planActions(c, null).use.label).toBe('Eat cheese');
    const b = holding('football', thing('t', 'table', [0.8, 0, 4]));
    expect(planActions(b, null).use.label).toBe('Swing football');
    expect(planActions(b, 't').use.label).toBe('Swing football');
  });

  it('a scripted strike lands by the same physics: a hammer knocks out, a sword leaves the part to its caller, a detach twice is one', () => {
    const blow = (tool: string, after: Step2[] = []) => {
      const e = world(thing('w', 'woman', [0, 0, 0]), thing('m', 'man', [2, 0, 1]), thing('s', tool, [-1, 0, 1]));
      const warns = warnings(e);
      const s = e.open(undefined, 'she hits him');
      for (const st of [{ op: 'call', verb: 'strike', roles: { self: 'w', target: 'm', tool: 's' } } as Step2, ...after]) e.append(s, st);
      e.seal(s);
      settle(e, 40);
      run(e, 3);
      return { e, warns };
    };
    const hammer = blow('hammer');
    expect(hammer.e.world.get('m')!.state.knocked_out).toBe(true);
    const sword = blow('sword');
    const man = sword.e.world.get('m')!;
    expect(Object.keys(man.state).filter((k) => k.startsWith('off_'))).toEqual([]);
    expect(man.state.knocked_out).toBeUndefined();
    // the prompt's "strike, then detach": the part comes off once, and a second detach of it is nothing
    const twice = blow('sword', [{ op: 'detach', id: 'm', part: 'm%head', ref: 'head' }, { op: 'detach', id: 'm', part: 'm%head' }]);
    expect(twice.e.world.list().filter((x) => x.state.piece_of === 'm').length).toBe(1);
    expect(isDead(twice.e.world.get('m'))).toBe(true);
  });
});

describe('every holdable demo word can be swung', () => {
  it('swings with no warning, the arm moving and the thing going with it, and is still held after', () => {
    const bad: string[] = [];
    let n = 0;
    let buttons = 0;
    for (const word of demoWords()) {
      if (!getFigure(word)) continue;
      const e = world(thing('it', word, [0.4, 0, 4.7]), thing('m', 'man', [0, 0, 3.6]), thing('t', 'table', [-1.4, 0, 4.2]), thing('c', 'cup', [0, 0, 0], { parent: 't', anchor: '@top' }));
      e.world.player.pos = [0, 0, 5];
      if (!e.hold('it')) continue;
      n++;
      run(e, 0.4);
      const warns = warnings(e);
      // on the use button when nothing is looked at, unless the thing has a use of its own there (cheese is eaten,
      // a cup poured out, a phone calls): then a click, the H key or a tap on one's own hands swings it
      const use = planActions(e, null).use;
      if (use.run?.kind === 'swing') {
        buttons++;
        runAction(e, use.run);
      } else {
        if (!use.run || use.disabled) bad.push(`${word}: neither a swing nor a use of its own on the use button (${use.label})`);
        if (!e.swing()) bad.push(`${word}: does not swing`);
      }
      let moved = 0;
      let acted = false;
      let from: number[] | null = null;
      for (let i = 0; i < 14; i++) {
        e.step();
        const b = e.world.get(PLAYER_BODY);
        const it = e.world.get('it');
        if (!b || !it) break;
        acted ||= !!actingHands(b).R;
        const at = e.world.worldPos(it);
        if (from) moved += Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]);
        from = at;
      }
      run(e, 3);
      if (warns.all.length) bad.push(`${word}: ${warns.all.map((x) => `${x.code} ${x.msg}`).join('; ')}`);
      if (!acted || moved < 0.5) bad.push(`${word}: nothing animates (hand ${acted}, moved ${moved.toFixed(2)} m)`);
      if (e.world.has('it') && e.world.player.held !== 'it') bad.push(`${word}: not in hand after`);
      if (e.world.has(PLAYER_BODY)) bad.push(`${word}: the body is still there`);
    }
    expect(n).toBeGreaterThan(40);
    expect(buttons).toBeGreaterThan(25);
    expect(bad).toEqual([]);
  }, 120000);
});
