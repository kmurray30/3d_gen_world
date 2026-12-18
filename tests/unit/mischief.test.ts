/**
 * Mischief (program/mischief.ts): every seed entry is valid data, picks a victim, and its steps run to the end
 * with the victim reacting while the player stays where they stand; the picks and runs are deterministic.
 */
import { describe, expect, it } from 'vitest';
import { getFigure } from '../../src/shared/figure/items';
import { isHandTool } from '../../src/shared/engine/tool';
import { DIRECT_MISCHIEF, MISCHIEF, PRANKED, buttPoint, checkMischief, directSteps, isAdult, isKindOf, lookZone, mischiefFor, mischiefSteps, pronounOf, victimWords, type DirectMischiefDef, type MischiefDef, type Mischief } from '../../src/shared/program/mischief';
import { digest } from '../../src/shared/engine/digest';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import type { Vec3 } from '../../src/shared/types';
import { run, settle, thing, warnings, world } from './program-helpers';

/** The first of an entry's words that is drawn. */
const wordOf = (d: MischiefDef) => d.words.find((w) => getFigure(w));

/** A world with the item (held when it is a hand tool or its entry says so, else standing near the player: universal
 *  rule 18, engine/tool.ts), the victim looked at, and a bystander. */
function scene(d: MischiefDef) {
  const item = wordOf(d)!;
  const victim = d.victim === 'creature' ? 'dog' : d.victim === 'thing' ? 'chair' : 'woman';
  const e = world(thing('it', item, [1.5, 0, 6]), thing('v', victim, [0, 0, 3]), thing('b', 'man', [2.5, 0, 2.5]));
  e.world.player.pos = [0, 0, 6];
  if (d.from === 'held' || isHandTool(e, e.world.get('it')!)) {
    expect(e.hold('it')).toBe(true);
    run(e, 0.1);
  }
  return e;
}

/** The button's pick for an entry's scene; an entry behind an earlier one for the same word (the candle's wish,
 *  after setting someone alight) is built directly, as the button would build it. */
function pickOf(e: Engine, d: MischiefDef): Mischief | null {
  const m = pick(e);
  if (!m || m.id === d.id) return m;
  const label = d.label.replace(/\{target\}/g, 'woman').replace(/\{item\}/g, wordOf(d)!);
  return { label, text: `i ${label}`, steps: mischiefSteps(e, d, e.world.get('it')!, e.world.get('v')!), score: 0.6, id: d.id, victim: 'v' };
}

/** The button's pick in a scene: with the item held, looking at the victim; else looking at the item where it stands. */
function pick(e: Engine): Mischief | null {
  return e.world.player.held === 'it' ? mischiefFor(e, e.world.get('it'), e.world.get('v')) : mischiefFor(e, undefined, e.world.get('it'));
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
      // held: looking at the victim; lying near: looking at the item
      const m = pickOf(e, d);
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
    // a laptop is a hand tool: nothing while it only lies there, the prank once it is held
    expect(e.world.player.held).toBe('it');
    const m = pick(e)!;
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
    // looked at on the ground it is only a piggy bank; in the hand it is begged with
    expect(mischiefFor(e, undefined, e.world.get('it'))).toBeNull();
    expect(e.hold('it')).toBe(true);
    run(e, 0.1);
    const m = pick(e)!;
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
    for (const id of ['laptop_shock', 'toaster_fire', 'snake_dangle']) {
      const d = MISCHIEF.find((x) => x.id === id)!;
      const ends = [0, 1].map(() => {
        const e = scene(d);
        const m = pick(e)!;
        play(e, m.steps, m.text);
        settle(e, 30);
        run(e, 1);
        return { steps: JSON.stringify(m.steps), end: digest(e.world) };
      });
      expect(ends[1]).toEqual(ends[0]);
    }
  });
});

/* ----- the direct ones: done to whoever is looked at, nothing in hand ----- */

/** A world with an adult victim (or a dog) looked at, and a bystander; nothing held. */
function directScene(victim = 'woman') {
  const e = world(thing('v', victim, [0, 0, 3]), thing('b', 'man', [2.5, 0, 2.5]));
  e.world.player.pos = [0, 0, 6];
  return e;
}

/** Press the evil button on what is looked at until it offers `id` (it rotates), and return that. The smack is
 *  offered only on their behind, so for it the crosshair is there. */
function pressUntil(e: Engine, id: string) {
  if (DIRECT_MISCHIEF.find((d) => d.id === id)?.look) {
    const m = mischiefFor(e, undefined, e.world.get('v'), buttPoint(e, e.world.get('v')!));
    if (m?.id !== id) throw new Error(`never offered ${id}`);
    return m;
  }
  for (let i = 0; i < 40; i++) {
    const m = mischiefFor(e, undefined, e.world.get('v'))!;
    if (m.id === id) return m;
    e.world.get('v')!.state[PRANKED] = ((e.world.get('v')!.state[PRANKED] as number) ?? 0) + 1;
  }
  throw new Error(`never offered ${id}`);
}

/** Words of people who are not adults (or may not be), drawn in the catalog. */
const YOUNG_WORDS = ['girl', 'boy', 'baby', 'child', 'school girl', 'school boy', 'teenager', 'teen', 'student', 'flower girl', 'altar boy', 'paperboy', 'snow suit kid', 'orphan', 'young bruce wayne'].filter((w) => getFigure(w));

describe('direct mischief', () => {
  it('has a valid set of 10 to 40 entries, every one aimed at a person needing an adult unless themed to a kind', () => {
    expect(checkMischief(DIRECT_MISCHIEF)).toEqual([]);
    expect(checkMischief([...MISCHIEF, ...DIRECT_MISCHIEF])).toEqual([]);
    expect(DIRECT_MISCHIEF.length).toBeGreaterThanOrEqual(10);
    expect(DIRECT_MISCHIEF.length).toBeLessThanOrEqual(40);
    for (const d of DIRECT_MISCHIEF) if (d.on !== 'creature' && !d.kinds) expect(d.needs?.adult, d.id).toBe(true);
    // the schema refuses one that is not
    expect(checkMischief([{ ...DIRECT_MISCHIEF[0], needs: undefined }]).length).toBe(1);
    expect(checkMischief([{ ...DIRECT_MISCHIEF[0], zone: 'chest' }]).length).toBe(1);
  });

  it('has nothing that touches a chest or anything private, and nothing comes off anyone', () => {
    const bad = /grop|boob|breast|chest|tit\b|crotch|genital|groin|pants(ing)?\b|strip|undress|naked|\bbra\b|kiss|lick (her|his|their)|sex|fondl|squeez|grab (her|his|their)/i;
    for (const d of [...DIRECT_MISCHIEF, ...MISCHIEF]) expect(JSON.stringify(d), d.id).not.toMatch(bad);
    // and no step any of them builds reaches for a chest
    const e = directScene();
    for (const d of DIRECT_MISCHIEF) expect(JSON.stringify(directSteps(e, d, e.world.get('v')!)), d.id).not.toMatch(/chest/);
  });

  it('decides adults conservatively, by the figure and the word', () => {
    const adults = ['woman', 'man', 'old woman', 'grandmother', 'cowboy'].filter((w) => getFigure(w));
    const e = world(...adults.map((w, i) => thing(`a${i}`, w, [i * 2, 0, 0])), ...YOUNG_WORDS.map((w, i) => thing(`y${i}`, w, [i * 2, 0, 5])), thing('d', 'dog', [0, 0, 9]), thing('c', 'chair', [3, 0, 9]));
    adults.forEach((w, i) => expect(isAdult(e, e.world.get(`a${i}`)!), w).toBe(true));
    YOUNG_WORDS.forEach((w, i) => expect(isAdult(e, e.world.get(`y${i}`)!), w).toBe(false));
    expect(isAdult(e, e.world.get('d')!)).toBe(false);
    expect(isAdult(e, e.world.get('c')!)).toBe(false);
    // a girl made big is still a girl; a woman labelled a kid is not taken for an adult
    const big = world(thing('g', 'girl', [0, 0, 0], { scale: 1.6 }), thing('w', 'woman', [2, 0, 0], { label: 'little Kim' }));
    expect(isAdult(big, big.world.get('g')!)).toBe(false);
    expect(isAdult(big, big.world.get('w')!)).toBe(false);
  });

  it('offers no prank on the dead, behind or not', () => {
    const e = directScene('woman');
    e.world.get('v')!.state.dead = true;
    expect(mischiefFor(e, undefined, e.world.get('v'), buttPoint(e, e.world.get('v')!))).toBeNull();
    for (let i = 0; i < 12; i++) expect(mischiefFor(e, undefined, e.world.get('v'))).toBeNull();
  });

  it('never offers a child anything edgy, however many times the button is pressed', () => {
    expect(YOUNG_WORDS.length).toBeGreaterThanOrEqual(8);
    // (only the mild acts themed to what they are: a baby is tickled)
    const direct = new Set(DIRECT_MISCHIEF.filter((d) => !d.kinds).map((d) => d.id));
    for (const d of DIRECT_MISCHIEF.filter((x) => x.kinds && x.on !== 'creature')) expect(d.needs?.adult, d.id).toBeUndefined();
    for (const w of YOUNG_WORDS) {
      const e = directScene(w);
      // holding something with no entry falls through to the direct ones for an adult: never for a child
      const h = world(thing('v', w, [0, 0, 3]), thing('it', 'chair', [0.5, 0, 6]));
      for (let n = 0; n < 2 * DIRECT_MISCHIEF.length; n++) {
        e.world.get('v')!.state[PRANKED] = n;
        const m = mischiefFor(e, undefined, e.world.get('v'));
        if (m) expect(direct.has(m.id), `${w}: ${m.id}`).toBe(false);
        h.world.get('v')!.state[PRANKED] = n;
        const m2 = mischiefFor(h, h.world.get('it'), h.world.get('v'));
        if (m2) expect(direct.has(m2.id), `${w} (holding): ${m2.id}`).toBe(false);
      }
    }
  });

  it('names her, his or their', () => {
    const e = world(thing('w', 'woman', [0, 0, 0]), thing('m', 'man', [2, 0, 0]), thing('t', 'tourist', [4, 0, 0]), thing('p', 'woman', [6, 0, 0], { label: 'policewoman' }), thing('f', 'man', [8, 0, 0], { label: 'fisherman' }));
    expect(['w', 'm', 't', 'p', 'f'].map((id) => pronounOf(e.world.get(id)!))).toEqual(['her', 'his', 'their', 'her', 'his']);
    const smack = (word: string) => pressUntil(directScene(word), 'butt_smack').label;
    expect(smack('woman')).toBe('Smack her ass');
    expect(smack('man')).toBe('Smack his ass');
    if (getFigure('tourist') && isAdult(directScene('tourist'), directScene('tourist').world.get('v')!)) expect(smack('tourist')).toBe('Smack their ass');
  });

  for (const d of DIRECT_MISCHIEF) {
    for (const victim of victimWords(d).filter((w) => getFigure(w)).slice(0, 2)) {
      it(`${d.id} on a ${victim}: runs, the victim reacts, the player stays put`, () => {
        const e = directScene(victim);
        const m = pressUntil(e, d.id);
        expect(m.victim).toBe('v');
        expect(m.label).not.toMatch(/[{}]/);
        const w = warnings(e);
        const evs: EngineEvent[] = [];
        e.on((ev) => evs.push(ev));
        const before: Vec3 = [...e.world.player.pos];
        play(e, m.steps, m.text);
        const t = settle(e, 30);
        expect(t, 'finishes').toBeLessThan(30);
        expect(e.world.player.pos).toEqual(before);
        expect(w.all.map((x) => `${x.code}: ${x.msg}`)).toEqual([]);
        const v = evs.filter((x) => 'id' in x && x.id === 'v');
        expect(v.some((x) => x.type === 'say'), 'the victim says something').toBe(true);
        expect(evs.some((x) => x.type === 'say' && x.id === 'player') || evs.some((x) => x.type === 'anim' && 'id' in x && /player/.test(String(x.id))), 'the player does their bit').toBe(true);
        expect(e.world.list().filter((x) => /^mischief_/.test(x.id))).toEqual([]);
        expect(e.world.get('v')!.state[PRANKED]).toBeGreaterThan(0);
      });
    }
  }

  it('smack her ass: she yelps and jumps, slaps the player back, tells them off and storms off', () => {
    const e = directScene();
    const m = pressUntil(e, 'butt_smack');
    expect(m.label).toBe('Smack her ass');
    const says: Array<{ id?: string; text: string }> = [];
    const anims: Array<{ id: string; name: string }> = [];
    const reaches: Array<{ id: string; to?: string }> = [];
    e.on((ev) => {
      if (ev.type === 'say') says.push({ id: ev.id, text: ev.text });
      if (ev.type === 'anim') anims.push({ id: ev.id, name: ev.name });
      if (ev.type === 'reach') reaches.push({ id: ev.id });
    });
    const p = e.world.player.pos;
    const d0 = Math.hypot(e.world.get('v')!.pos[0] - p[0], e.world.get('v')!.pos[2] - p[2]);
    play(e, m.steps, m.text);
    settle(e, 30);
    const order = says.map((s) => `${s.id}: ${s.text}`);
    const at = (re: RegExp) => order.findIndex((s) => re.test(s));
    expect(at(/^player: \*SMACK!\*/)).toBeGreaterThanOrEqual(0);
    expect(at(/^v: EEEK!/)).toBeGreaterThan(at(/^player: \*SMACK!\*/));
    expect(at(/^player: OW!/)).toBeGreaterThan(at(/^v: EEEK!/));
    expect(anims.some((a) => a.id === 'v' && a.name === 'jump')).toBe(true);
    expect(anims.some((a) => a.id === 'v' && a.name === 'whirl')).toBe(true);
    expect(reaches.some((r) => r.id === 'v')).toBe(true);
    // a bystander saw it
    expect(says.some((s) => s.id === 'b')).toBe(true);
    // she ends up well away from the player, glaring
    const v1 = e.world.get('v')!.pos;
    expect(Math.hypot(v1[0] - p[0], v1[2] - p[2])).toBeGreaterThan(d0 + 2);
    expect(e.world.get('v')!.state.knocked_out).not.toBe(true);
  });

  it('holding something with an entry, that comes first; holding nothing of use, the direct ones', () => {
    const e = world(thing('v', 'woman', [0, 0, 3]), thing('it', 'cheese', [0.5, 0, 6]), thing('c', 'chair', [3, 0, 6]));
    e.world.player.pos = [0, 0, 6];
    expect(e.hold('it')).toBe(true);
    run(e, 0.1);
    expect(mischiefFor(e, e.world.get('it'), e.world.get('v'))!.id).toBe('cheese_waft');
    const ids = new Set(DIRECT_MISCHIEF.map((d) => d.id));
    expect(ids.has(mischiefFor(e, e.world.get('c'), e.world.get('v'))!.id)).toBe(true);
    expect(ids.has(mischiefFor(e, undefined, e.world.get('v'))!.id)).toBe(true);
  });

  it('rotates on each press, through every one that fits, deterministically', () => {
    const seq = () => {
      const e = directScene();
      const out: string[] = [];
      for (let i = 0; i < 12; i++) {
        const m = mischiefFor(e, undefined, e.world.get('v'))!;
        out.push(m.id);
        // pressing it raises the count (its first step)
        expect(m.steps[0]).toEqual({ op: 'set', id: 'v', state: { [PRANKED]: i + 1 } });
        e.world.get('v')!.state[PRANKED] = i + 1;
      }
      return out;
    };
    const a = seq();
    expect(seq()).toEqual(a);
    const people = DIRECT_MISCHIEF.filter((d) => d.on !== 'creature' && !d.look).map((d) => d.id);
    for (let i = 1; i < a.length; i++) expect(a[i], `press ${i}`).not.toBe(a[i - 1]);
    expect(new Set(a.slice(0, people.length)).size).toBe(Math.min(12, people.length));
    // a real press through the engine moves it on too
    const e = directScene();
    const m0 = mischiefFor(e, undefined, e.world.get('v'))!;
    play(e, m0.steps, m0.text);
    settle(e, 30);
    expect(e.world.get('v')!.state[PRANKED]).toBe(1);
  });

  it('a dog gets what is themed to dogs first (never set on anyone: universal rule 23), then mooned, farted at and so on', () => {
    const e = world(thing('v', 'dog', [0, 0, 3]), thing('w', 'woman', [2, 0, 3]));
    e.world.player.pos = [0, 0, 6];
    const first = DIRECT_MISCHIEF.find((d) => d.id === mischiefFor(e, undefined, e.world.get('v'))!.id)!;
    expect(first.kinds && isKindOf(e.world.get('v')!, first.kinds)).toBe(true);
    const seen = new Set<string>();
    for (let n = 1; n < 12; n++) {
      e.world.get('v')!.state[PRANKED] = n;
      seen.add(mischiefFor(e, undefined, e.world.get('v'))!.id);
    }
    expect(seen.has('moon')).toBe(true);
    const moon = pressUntil(directScene('dog'), 'moon');
    expect(moon.label).toBe('Moon dog');
  });

  it('replays the same: a smack and a moon give the same world twice', () => {
    for (const id of ['butt_smack', 'moon', 'wet_willy']) {
      const ends = [0, 1].map(() => {
        const e = directScene();
        const m = pressUntil(e, id);
        play(e, m.steps, m.text);
        settle(e, 30);
        run(e, 1);
        return { steps: JSON.stringify(m.steps), end: digest(e.world) };
      });
      expect(ends[1], id).toEqual(ends[0]);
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

  it('slap_back marches a person up to someone and slaps them', () => {
    const e = world(thing('v', 'woman', [0, 0, 0]), thing('m', 'man', [0, 0, 5]));
    const w = warnings(e);
    const reaches: string[] = [];
    e.on((ev) => ev.type === 'reach' && reaches.push(ev.id));
    play(e, [{ op: 'call', verb: 'slap_back', roles: { self: 'v', target: 'm' } }], 'she slaps him');
    expect(settle(e, 30)).toBeLessThan(30);
    expect(w.all).toEqual([]);
    expect(reaches).toContain('v');
    const p = e.world.get('v')!.pos;
    expect(Math.hypot(p[0], p[2] - 5)).toBeLessThan(2);
  });
});
