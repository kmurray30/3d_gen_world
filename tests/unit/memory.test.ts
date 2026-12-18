/**
 * Characters remember (universal rule 17; shared/mind/memory.ts): what is done to them, by whom, and what they see,
 * written by the engine, saved and replayed; it shows in their reactions (escalating repeats), their minds (avoid,
 * glare, flee, greet warmly), their social acts (a refused handshake) and the world line and talk prompt.
 */
import { describe, expect, it } from 'vitest';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { DIRECT_MISCHIEF, MISCHIEF, buttPoint, mischiefFor, mischiefSteps, victimWords, type MischiefDef } from '../../src/shared/program/mischief';
import { MEMORY_CAP, Memory, labelMemory, memoryFields, pastTense } from '../../src/shared/mind/memory';
import { planActions } from '../../src/shared/engine/player-actions';
import { getFigure } from '../../src/shared/figure/items';
import type { Step2 } from '../../src/shared/program/schema';
import type { World } from '../../src/shared/types';
import { run, settle, thing, world } from './program-helpers';

function play(e: Engine, steps: readonly unknown[], text: string, verb = 'command'): void {
  const s = e.open(undefined, text, { actor: 'player', verb });
  for (const st of steps) e.append(s, structuredClone(st) as never);
  e.seal(s);
}

/** A man (the victim) with his back to the player, a woman watching a few metres off, and a girl far away. */
function scene(): Engine {
  const e = world(thing('man', 'man', [0, 0, 3]), thing('woman', 'woman', [2.5, 0, 2.5]), thing('girl', 'girl', [30, 0, 30]));
  e.world.player.pos = [0, 0, 6];
  // his back to the player (the player stands at +z)
  e.world.get('man')!.yaw = 180;
  return e;
}

function smack(e: Engine): { label: string; steps: Step2[]; says: string[] } {
  const m = mischiefFor(e, undefined, e.world.get('man'), buttPoint(e, e.world.get('man')!));
  if (m?.id !== 'butt_smack') throw new Error(`no smack: ${m?.id}`);
  const says: string[] = [];
  const off = e.on((ev: EngineEvent) => {
    if (ev.type === 'say' && ev.id === 'man') says.push(ev.text);
  });
  play(e, m.steps, m.text);
  settle(e, 40);
  off?.();
  return { label: m.label, steps: m.steps, says };
}

describe('memory: what is done to a character', () => {
  it('a smack is remembered with who did it, and his feeling about the player drops', () => {
    const e = scene();
    expect(e.memory.feelingAbout('man', 'player').attitude).toBe(0);
    smack(e);
    const mem = e.memory.memoryOf('man');
    const ep = mem.find((x) => x.kind === 'butt_smack');
    expect(ep).toBeDefined();
    expect(ep!.who).toBe('player');
    expect(ep!.text).toBe('the player smacked my ass');
    expect(ep!.v).toBeLessThan(-0.5);
    const f = e.memory.feelingAbout('man', 'player');
    expect(f.attitude).toBeLessThan(-0.35);
    expect(f.grudge).toBe(true);
    // he remembers slapping the player back
    expect(mem.some((x) => x.did && x.kind === 'slapped_back' && x.who === 'player')).toBe(true);
  });

  it('a second smack gets "AGAIN?!" and a third a harder slap and "THAT\'S IT!"; they merge as ×3', () => {
    const e = scene();
    const first = smack(e);
    expect(first.says.join(' | ')).not.toMatch(/AGAIN/);
    e.world.get('man')!.pos = [0, 0, 3];
    e.world.get('man')!.yaw = 180;
    const second = smack(e);
    expect(second.says).toContain('AGAIN?!');
    e.world.get('man')!.pos = [0, 0, 3];
    e.world.get('man')!.yaw = 180;
    const third = smack(e);
    expect(third.says.some((s) => s.startsWith("THAT'S IT!"))).toBe(true);
    // harder: he slaps with the other hand too
    expect(third.steps.length).toBeGreaterThan(first.steps.length);
    const ep = e.memory.memoryOf('man').find((x) => x.kind === 'butt_smack')!;
    expect(ep.n).toBe(3);
    expect(e.memory.summary('man')[0]).toMatch(/smacked my ass \u00d73/);
    expect(e.memory.feelingAbout('man', 'player').attitude).toBeLessThan(-0.8);
  });

  it('through the action bar, the second smack is a smack too (the grudge refuses handshakes, not pranks)', () => {
    const e = scene();
    smack(e);
    const man = e.world.get('man')!;
    man.pos = [0, 0, 3];
    man.yaw = 180;
    const evil = planActions(e, 'man', buttPoint(e, man)).evil;
    expect(evil?.label).toBe('Smack his ass');
    const steps = (evil!.run as { steps: Step2[] }).steps;
    expect(JSON.stringify(steps)).toContain('AGAIN?!');
    expect(JSON.stringify(steps)).not.toContain('Not after what you did');
  });

  it('a witness remembers it weaker, and one far away not at all', () => {
    const e = scene();
    smack(e);
    const seen = e.memory.memoryOf('woman').find((x) => x.kind === 'butt_smack');
    expect(seen?.seen).toBe(true);
    expect(seen!.text).toBe('the player smacked the man\u2019s ass');
    const victim = e.memory.feelingAbout('man', 'player').attitude;
    const witness = e.memory.feelingAbout('woman', 'player').attitude;
    expect(witness).toBeLessThan(0);
    expect(witness).toBeGreaterThan(victim);
    expect(e.memory.memoryOf('girl')).toEqual([]);
  });

  it('a pal laughs off a mild prank that a stranger would not', () => {
    const e = scene();
    // two hugs make a pal
    for (let k = 0; k < 2; k++) {
      play(e, [{ op: 'call', verb: 'hug', roles: { self: 'player', other: 'woman' } }], 'i hug the woman');
      settle(e, 20);
      run(e, 4);
    }
    expect(e.memory.feelingAbout('woman', 'player').fond).toBe(true);
    const d = DIRECT_MISCHIEF.find((x) => x.id === 'raspberry')!;
    const says: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say' && ev.id === 'woman') says.push(ev.text);
    });
    const m = directOn(e, d.id, 'woman');
    play(e, m, 'i blow a raspberry at the woman');
    settle(e, 30);
    expect(says.some((s) => /Good one|Oh, you|Classic|got me/.test(s))).toBe(true);
    expect(e.memory.feelingAbout('woman', 'player').fond).toBe(true);
  });

  it('the memory is capped, keeps the important, and fades with the clock', () => {
    const e = scene();
    const man = e.world.get('man')!;
    e.memory.happened(man, 'burned', 'player');
    for (let k = 0; k < MEMORY_CAP + 15; k++) e.memory.record('man', { kind: `chat_${k}`, who: 'girl', v: 0.05, i: 0.2, text: `the girl said hi ${k}` });
    const mem = e.memory.memoryOf('man');
    expect(mem.length).toBe(MEMORY_CAP);
    expect(mem.some((x) => x.kind === 'burned')).toBe(true);
    expect(e.memory.feelingAbout('man', 'player').scared).toBe(true);
    // half an hour of the world's clock on: still a grudge, no longer scared
    e.world.clock += 600;
    const later = e.memory.feelingAbout('man', 'player');
    expect(later.scared).toBe(false);
    expect(later.grudge).toBe(true);
    e.world.clock += 3 * 3600;
    expect(e.memory.feelingAbout('man', 'player').grudge).toBe(false);
  });
});

/** A direct prank's steps on `victim` as the evil button would build them. */
function directOn(e: Engine, id: string, victim: string): Step2[] {
  const d = DIRECT_MISCHIEF.find((x) => x.id === id)!;
  for (let k = 0; k < 40; k++) {
    const m = mischiefFor(e, undefined, e.world.get(victim));
    if (m?.id === id) return m.steps;
    e.world.get(victim)!.state.pranked = k + 1;
  }
  throw new Error(`never offered ${d.id}`);
}

describe('memory: it shows', () => {
  it('angry, he will not shake hands on the button, and grumbles but does it when told in words', () => {
    const e = scene();
    e.world.get('man')!.yaw = 0;
    const plan0 = planActions(e, 'man');
    const shake = Object.values(plan0).find((a) => a?.label?.startsWith('Shake hands'));
    expect(shake?.run?.kind).toBe('steps');
    e.memory.happened(e.world.get('man')!, 'butt_smack', 'player');
    const plan = planActions(e, 'man');
    const refused = Object.values(plan).find((a) => a?.label?.startsWith('Shake hands'));
    const says: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say' && ev.id === 'man') says.push(ev.text);
    });
    play(e, (refused!.run as { steps: Step2[] }).steps, 'i shake hands with the man');
    settle(e, 20);
    expect(says).toContain('Hmph. Not after what you did.');
    expect(e.memory.memoryOf('man').some((x) => x.kind === 'handshake')).toBe(false);
    // typed: he grumbles, then does it
    says.length = 0;
    e.world.get('man')!.pos = [0, 0, 4.4];
    play(e, [{ op: 'call', verb: 'handshake', roles: { self: 'player', other: 'man' } }], 'shake hands with the man');
    settle(e, 20);
    expect(says.some((s) => /forgotten|Just this once|If I must/.test(s))).toBe(true);
    expect(e.memory.memoryOf('man').some((x) => x.kind === 'handshake' && x.who === 'player')).toBe(true);
  });

  it('his mind snubs the player for a while (no hello, a glare and his back turned), and that fades', () => {
    const e = scene();
    e.idle.enabled = true;
    smack(e);
    const goals: string[] = [];
    e.on((ev) => {
      if (ev.type === 'mind' && ev.id === 'man') goals.push(`${ev.goal}:${ev.target ?? ''}`);
    });
    // a lonely man, the player walks up to him
    const st = e.minds.stateOf(e.world.get('man')!);
    st.social = 1;
    e.world.player.pos = [e.world.get('man')!.pos[0], 0, e.world.get('man')!.pos[2] + 2];
    run(e, 30);
    expect(goals.some((g) => g === 'snub:player')).toBe(true);
    expect(goals.some((g) => g === 'greet:player')).toBe(false);
    // hours later it has faded: he greets the player again
    e.world.clock += 4 * 3600;
    goals.length = 0;
    st.social = 1;
    e.world.player.pos = [e.world.get('man')!.pos[0], 0, e.world.get('man')!.pos[2] + 2];
    run(e, 30);
    expect(goals.some((g) => g === 'snub:player')).toBe(false);
    expect(goals.some((g) => g.startsWith('greet'))).toBe(true);
  });

  it('someone who set him on fire is fled from on sight', () => {
    const e = scene();
    e.idle.enabled = true;
    e.memory.happened(e.world.get('man')!, 'burned', 'player');
    const goals: string[] = [];
    e.on((ev) => {
      if (ev.type === 'mind' && ev.id === 'man') goals.push(`${ev.goal}:${ev.target ?? ''}`);
    });
    e.world.player.pos = [0, 0, 5];
    run(e, 5);
    expect(goals).toContain('flee:player');
  });

  it('the world line and the talk context say what he feels and remembers', () => {
    const e = scene();
    smack(e);
    const f = memoryFields(e, e.world.get('man')!, 'man');
    expect(f.mood).toMatch(/^angry at player \(smacked his ass\)/);
    expect(f.remembers?.[0]).toMatch(/^the player smacked my ass \(just now\)$/);
    // not the target: the mood only
    expect(memoryFields(e, e.world.get('man')!, 'woman').remembers).toBeUndefined();
  });
});

describe('memory: saved and replayed', () => {
  it('survives a save and load, and a replay of the log digests the same', () => {
    const w: World = { slug: 'mem', rev: 1, player: { pos: [0, 0, 6], yaw: 0, pitch: 0 }, entities: [thing('man', 'man', [0, 0, 3]), thing('woman', 'woman', [2.5, 0, 2.5])], createdAt: 0, seed: 5 };
    w.entities[0].yaw = 180;
    const e = new Engine(structuredClone(w));
    e.fixedStep = true;
    e.idle.enabled = false;
    e.startLog(new CommandLog());
    const m = mischiefFor(e, undefined, e.world.get('man'), buttPoint(e, e.world.get('man')!))!;
    play(e, m.steps, m.text);
    for (let k = 0; k < 600; k++) e.advance(1 / 30);
    const want = digest(e.world);
    expect(e.memory.memoryOf('man').length).toBeGreaterThan(0);
    const saved = JSON.parse(JSON.stringify(e.world.toWorld())) as World;
    expect(saved.memories?.man?.length).toBeGreaterThan(0);
    const loaded = new Engine(saved);
    expect(digest(loaded.world)).toBe(want);
    expect(loaded.memory.feelingAbout('man', 'player').grudge).toBe(true);
    const r = replay(structuredClone(w), CommandLog.from(JSON.parse(JSON.stringify(e.log))), { idle: false });
    expect(digest(r.world)).toBe(want);
    expect(r.memory.memoryOf('man')).toEqual(e.memory.memoryOf('man'));
  });
});

describe('memory: in words', () => {
  it('turns a button into a memory', () => {
    expect(pastTense('smack')).toBe('smacked');
    expect(pastTense('give')).toBe('gave');
    expect(pastTense('beg')).toBe('begged');
    expect(pastTense('fake-sneeze')).toBe('fake-sneezed');
    expect(labelMemory('Smack {their} ass')).toBe('{who} smacked {my} ass');
    expect(labelMemory('Set {target}\u2019s hair on fire')).toBe('{who} set {my} hair on fire');
    expect(labelMemory('Prank call {target}')).toBe('{who} prank-called {me}');
    expect(Memory.feelWord({ attitude: -0.6, grudge: true, scared: false, fond: false })).toBe('angry at');
  });
});

/* ----- the sweep: everything done to someone in the demo is remembered ----- */

/** The first of an entry's words that is drawn. */
const wordOf = (d: MischiefDef) => d.words.find((w) => getFigure(w));

describe('memory sweep: every prank, reaction-setting verb and sim effect leaves an episode on its victim', () => {
  for (const d of DIRECT_MISCHIEF) {
    it(`prank ${d.id}`, () => {
      const victim = victimWords(d).find((w) => getFigure(w))!;
      const e = world(thing('v', victim, [0, 0, 3]));
      e.world.player.pos = [0, 0, 6];
      if (d.look) e.world.get('v')!.yaw = 180;
      const m = d.look ? mischiefFor(e, undefined, e.world.get('v'), buttPoint(e, e.world.get('v')!)) : null;
      const steps = m?.id === d.id ? m.steps : directOn(e, d.id, 'v');
      play(e, steps, d.id);
      settle(e, 40);
      const ep = e.memory.memoryOf('v').find((x) => x.kind === d.id);
      expect(ep, d.id).toBeDefined();
      expect(ep!.who).toBe('player');
      expect(ep!.text).not.toMatch(/[{}]/);
    });
  }
  for (const d of MISCHIEF.filter((x) => x.victim !== 'thing')) {
    it(`item prank ${d.id}`, () => {
      const item = wordOf(d)!;
      const victim = d.victim === 'creature' ? 'dog' : 'woman';
      const e = world(thing('it', item, [1.5, 0, 6]), thing('v', victim, [0, 0, 3]));
      e.world.player.pos = [0, 0, 6];
      if (d.from === 'held') {
        expect(e.hold('it')).toBe(true);
        run(e, 0.1);
      }
      play(e, mischiefSteps(e, d, e.world.get('it')!, e.world.get('v')!), d.id);
      settle(e, 40);
      const ep = e.memory.memoryOf('v').find((x) => x.kind === d.id);
      expect(ep, d.id).toBeDefined();
      expect(ep!.who).toBe('player');
      expect(ep!.text, d.id).not.toMatch(/[{}]/);
    });
  }
  const verbs: Array<{ verb: string; roles: Record<string, string>; extra?: string[] }> = [
    { verb: 'hug', roles: { self: 'player', other: 'v' } },
    { verb: 'handshake', roles: { self: 'player', other: 'v' } },
    { verb: 'strike', roles: { self: 'player', target: 'v', tool: 'it' }, extra: ['it:sword'] },
    { verb: 'give', roles: { self: 'm', item: 'it', target: 'v' }, extra: ['it:cheese', 'm:man'] },
    { verb: 'pour', roles: { self: 'player', item: 'it', target: 'v' }, extra: ['it:bucket'] },
    { verb: 'slap_back', roles: { self: 'm', target: 'v' }, extra: ['m:man'] },
  ];
  for (const c of verbs) {
    it(`verb ${c.verb}`, () => {
      const things = [thing('v', 'woman', [0, 0, 4.6])];
      for (const x of c.extra ?? []) {
        const [id, word] = x.split(':');
        things.push(thing(id, word, id === 'm' ? [1.2, 0, 4.6] : [0.5, 0, 5.5]));
      }
      const e = world(...things);
      e.world.player.pos = [0, 0, 6];
      if (c.verb === 'pour') e.world.get('it')!.state.fill = 1;
      if (c.roles.self === 'player' && c.extra?.some((x) => x.startsWith('it:')) && c.verb !== 'pour') e.hold('it');
      play(e, [{ op: 'call', verb: c.verb, roles: c.roles }], c.verb);
      settle(e, 30);
      const ep = e.memory.memoryOf('v').find((x) => x.kind === c.verb);
      expect(ep, c.verb).toBeDefined();
      expect(ep!.who).toBe(c.roles.self);
    });
  }
  it('sim: set on fire, knocked out, zapped, a thing thrown at them, a head off (witnesses), their phone ruined, a talk', () => {
    const e = world(thing('v', 'man', [0, 0, 3]), thing('w', 'woman', [2, 0, 3]), thing('ph', 'smart phone', [8, 0, 8]), thing('ball', 'tennis ball', [0.3, 0, 5.8]));
    e.world.player.pos = [0, 0, 6];
    e.world.get('ph')!.state.owner = 'v';
    play(e, [{ op: 'set', id: 'v', state: { on_fire: true } }], 'set the man on fire');
    settle(e, 5);
    play(e, [{ op: 'set', id: 'v', state: { on_fire: false, knocked_out: true } }], 'knock him out');
    settle(e, 5);
    play(e, [{ op: 'set', id: 'v', state: { knocked_out: false, frazzled: true } }], 'zap');
    settle(e, 5);
    expect(e.hold('ph')).toBe(true);
    play(e, [{ op: 'set', id: 'ph', state: { broken: true } }], 'break the phone');
    settle(e, 5);
    const kinds = e.memory.memoryOf('v').map((x) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['burned', 'knocked_out', 'zapped', 'took', 'ruined']));
    expect(e.memory.memoryOf('v').find((x) => x.kind === 'ruined')!.text).toBe('the player ruined my smart phone');
    // thrown at
    e.release('drop');
    expect(e.hold('ball')).toBe(true);
    const plan = planActions(e, 'v');
    const throwAt = plan.extra;
    expect(throwAt.run).toMatchObject({ kind: 'release', how: 'throw' });
    play(e, (throwAt!.run as { then: Step2[] }).then, 'throw');
    settle(e, 5);
    expect(e.memory.memoryOf('v').some((x) => x.kind === 'thrown_at' && x.who === 'player')).toBe(true);
    // a talk turn
    const s = e.open(undefined, 'Hello', { actor: 'player', verb: 'talk' });
    e.append(s, { op: 'say', id: 'player', text: 'Hello there', dur: 1 } as never);
    e.append(s, { op: 'say', id: 'v', text: 'Oh. Hi.', dur: 1 } as never);
    e.seal(s);
    settle(e, 5);
    expect(e.memory.memoryOf('v').find((x) => x.kind === 'talked')?.text).toMatch(/Hello there/);
    // a head off: the woman saw him die, and who did it
    play(e, [{ op: 'detach', id: 'v', part: 'v%head' }], 'cut off his head');
    settle(e, 5);
    expect(e.memory.memoryOf('w').some((x) => x.kind === 'saw_death' && x.who === 'player')).toBe(true);
    expect(e.memory.feelingAbout('w', 'player').scared).toBe(true);
  });
});
