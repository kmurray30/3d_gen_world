/**
 * Mischief that shows (program/mischief.ts): every entry, played in the lab, visibly moves. The player's body (or
 * the item) does something, the victim's body reacts, and whatever lands on them from a distance gets there as
 * bits that fly from the mouth or the item. Also: the candle sets things alight for real (the kernel's fire), the
 * smack is only offered on someone's behind, and the pranks run as library verbs from typed commands.
 */
import { describe, expect, it } from 'vitest';
import { getFigure } from '../../src/shared/figure/items';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { DIRECT_MISCHIEF, MISCHIEF, buttPoint, directSteps, lookZone, mischiefFor, mischiefSteps, prankSteps, shotFor, victimWords, type MischiefDef } from '../../src/shared/program/mischief';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { planActions } from '../../src/shared/engine/player-actions';
import { digest } from '../../src/shared/engine/digest';
import { STEP_S, type Engine, type EngineEvent } from '../../src/shared/engine/index';
import type { Step2 } from '../../src/shared/program/schema';
import type { Vec3 } from '../../src/shared/types';

const wordOf = (d: MischiefDef) => d.words.find((w) => getFigure(w))!;

function play(e: Engine, steps: Step2[], text: string): void {
  const s = e.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const st of steps) e.append(s, st);
  e.seal(s);
}

const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

interface Watch {
  evs: EngineEvent[];
  /** Each flying bit: where it started, how near it got to the victim, and how far it went. */
  bits: Map<string, { from: Vec3; start: number; nearest: number }>;
}

/** Play steps and run them out, watching the events and every `mischief_` thing's flight. */
function watch(e: Engine, steps: Step2[], victim: string, limit = 30): Watch {
  const evs: EngineEvent[] = [];
  e.on((ev) => evs.push(ev));
  const bits = new Map<string, { from: Vec3; start: number; nearest: number }>();
  play(e, steps, 'mischief');
  for (let t = 0; e.busy && t < limit; t += STEP_S) {
    e.step();
    const v = e.world.get(victim);
    if (!v) continue;
    const at = e.world.worldPos(v);
    const aim: Vec3 = [at[0], at[1] + 1, at[2]];
    for (const x of e.world.list()) {
      if (!/^mischief_/.test(x.id)) continue;
      const p = e.world.worldPos(x);
      const b = bits.get(x.id) ?? { from: [...p] as Vec3, start: dist3(p, aim), nearest: Infinity };
      b.nearest = Math.min(b.nearest, dist3(p, aim));
      bits.set(x.id, b);
    }
  }
  return { evs, bits };
}

const PLAYER = new Set(['player', PLAYER_BODY]);
/** The player's body or the item moved: a gesture, a reach, a part posed. */
const doerMoved = (w: Watch, item?: string) => w.evs.some((x) => (x.type === 'anim' || x.type === 'reach' || x.type === 'pose') && (PLAYER.has(x.id) || x.id === item));
/** The victim's body reacted: a gesture or whole-body move, or a reach (a wipe, a pat, a slap back). */
const victimMoved = (w: Watch, v: string) => w.evs.some((x) => (x.type === 'anim' || x.type === 'reach') && x.id === v);
/** Something flew from the doer to the victim: it went most of the way there. */
const flew = (w: Watch) => [...w.bits.values()].some((b) => b.start > 0.8 && b.nearest < 0.45 * b.start);

describe('every mischief is animated', () => {
  for (const d of MISCHIEF) {
    it(`${d.id}: the player or the item moves, the victim reacts with their body${d.hit || d.launch || d.ignite ? ', something flies at them' : ''}`, () => {
      const victim = d.victim === 'creature' ? 'dog' : 'woman';
      const e = labEngine([labThing('it', wordOf(d), [1.5, 0, 6]), labThing('v', victim, [0, 0, 3])], { player: [0, 0, 6] });
      if (d.from === 'held') {
        expect(e.hold('it')).toBe(true);
        for (let i = 0; i < 3; i++) e.step();
      }
      const w = watch(e, mischiefSteps(e, d, e.world.get('it')!, e.world.get('v')!), 'v');
      expect(w.evs.filter((x) => x.type === 'warn').map((x) => (x as { msg: string }).msg)).toEqual([]);
      expect(doerMoved(w, 'it'), 'the player or the item moves').toBe(true);
      expect(victimMoved(w, 'v'), 'the victim reacts with their body').toBe(true);
      if (d.hit || d.launch || d.ignite) expect(flew(w), 'something flies to the victim').toBe(true);
      expect(e.world.list().filter((x) => /^mischief_/.test(x.id))).toEqual([]);
    });
  }
  for (const d of DIRECT_MISCHIEF) {
    const victim = victimWords(d).find((w) => getFigure(w))!;
    it(`${d.id} on a ${victim}: the player moves, the victim reacts with their body${shotFor(d, false) || d.launch ? ', something flies at them' : ''}`, () => {
      const e = labEngine([labThing('v', victim, [0, 0, 3])], { player: [0, 0, 6] });
      const w = watch(e, directSteps(e, d, e.world.get('v')!), 'v');
      expect(w.evs.filter((x) => x.type === 'warn').map((x) => (x as { msg: string }).msg)).toEqual([]);
      expect(doerMoved(w), 'the player moves').toBe(true);
      expect(victimMoved(w, 'v'), 'the victim reacts with their body').toBe(true);
      // what lands from a distance (a burp, a spit, a sneeze) flies there; a smack is the hand
      if (shotFor(d, false) || d.launch) expect(flew(w), 'something flies to the victim').toBe(true);
      expect(e.world.list().filter((x) => /^mischief_/.test(x.id))).toEqual([]);
    });
  }

  it('spitting seeds: three seeds leave the mouth one after another and reach her head', () => {
    const d = MISCHIEF.find((x) => x.id === 'watermelon_seeds')!;
    const e = labEngine([labThing('it', 'watermelon', [0.5, 0, 6]), labThing('v', 'woman', [0, 0, 3])], { player: [0, 0, 6] });
    expect(e.hold('it')).toBe(true);
    e.step();
    const w = watch(e, mischiefSteps(e, d, e.world.get('it')!, e.world.get('v')!), 'v');
    expect([...w.bits.keys()].sort()).toEqual(['mischief_bit0', 'mischief_bit1', 'mischief_bit2']);
    for (const b of w.bits.values()) {
      expect(b.from[1], 'from mouth height').toBeGreaterThan(1.2);
      expect(b.nearest).toBeLessThan(0.45 * b.start);
    }
    // the watermelon goes to the mouth, and she wipes her face
    expect(w.evs.some((x) => x.type === 'reach' && x.id === PLAYER_BODY && x.to?.includes('mouth'))).toBe(true);
    expect(w.evs.some((x) => x.type === 'reach' && x.id === 'v' && x.to?.includes('face'))).toBe(true);
  });
});

describe('fire: the evil candle sets things alight', () => {
  it('holding a candle and looking at the sofa: it really burns, and the fire spreads', () => {
    const e = labEngine([labThing('it', 'candle', [0.3, 0, 6]), labThing('s', 'sofa', [0, 0, 4.5]), labThing('r', 'rug', [1.1, 0, 4.5]), labThing('b', 'man', [3, 0, 4])], { player: [0, 0, 6] });
    expect(e.hold('it')).toBe(true);
    e.step();
    const m = mischiefFor(e, e.world.get('it'), e.world.get('s'))!;
    expect(m.id).toBe('candle_ignite');
    expect(m.label).toBe('Set sofa on fire');
    const w = watch(e, m.steps, 's');
    expect(e.world.get('it')!.state.on_fire, 'the candle is lit').toBe(true);
    expect(e.world.get('s')!.state.on_fire).toBe(true);
    expect(e.world.get('s')!.effects).toContain('fire');
    expect(flew(w), 'an ember flies to it').toBe(true);
    expect(w.evs.some((x) => x.type === 'say' && x.id === 'b' && /FIRE/.test(x.text))).toBe(true);
    // the kernel burns it on, and it catches the rug beside it
    for (let i = 0; i < 30 * 40 && e.world.get('r')?.state.on_fire !== true; i++) e.step();
    expect(e.world.get('r')?.state.on_fire).toBe(true);
  });

  it("holding a candle and looking at a woman: her hair catches, she runs, pats it out and glares", () => {
    const e = labEngine([labThing('it', 'candle', [0.3, 0, 6]), labThing('v', 'woman', [0, 0, 3.5])], { player: [0, 0, 6] });
    expect(e.hold('it')).toBe(true);
    e.step();
    const m = mischiefFor(e, e.world.get('it'), e.world.get('v'))!;
    expect(m.label).toBe('Set woman\u2019s hair on fire');
    const fire: boolean[] = [];
    e.on((ev) => ev.type === 'stateChange' && ev.id === 'v' && ev.key === 'on_fire' && fire.push(ev.value === true));
    const p = e.world.player.pos;
    const d0 = flat(e.world.get('v')!.pos, p);
    const w = watch(e, m.steps, 'v');
    expect(fire).toEqual([true, false]);
    const says = w.evs.filter((x) => x.type === 'say' && x.id === 'v').map((x) => (x as { text: string }).text);
    expect(says.some((t) => /HAIR/.test(t))).toBe(true);
    expect(says.some((t) => /pat pat/.test(t))).toBe(true);
    expect(w.evs.some((x) => x.type === 'reach' && x.id === 'v' && x.to?.includes('head'))).toBe(true);
    expect(w.evs.some((x) => x.type === 'effect' && x.id === 'v' && x.name === 'steam')).toBe(true);
    expect(flat(e.world.get('v')!.pos, p)).toBeGreaterThan(d0 + 2);
    expect(e.world.get('v')!.effects).not.toContain('fire');
  });

  it('a candle in the hand (never one only looked at), a lantern and a campfire set people alight too; a stone thing never', () => {
    const e = labEngine([labThing('it', 'candle', [0.6, 0, 5]), labThing('v', 'man', [0, 0, 3.5])], { player: [0, 0, 6] });
    // a candle is a hand tool: on the table it only stands there (universal rule 18)
    expect(mischiefFor(e, undefined, e.world.get('it'))).toBeNull();
    expect(e.hold('it')).toBe(true);
    e.step();
    expect(mischiefFor(e, e.world.get('it'), e.world.get('v'))!.label).toBe('Set man\u2019s hair on fire');
    const l = labEngine([labThing('it', 'lantern', [0.3, 0, 6]), labThing('d', 'dog', [0, 0, 4])], { player: [0, 0, 6] });
    expect(l.hold('it')).toBe(true);
    l.step();
    expect(mischiefFor(l, l.world.get('it'), l.world.get('d'))!.label).toBe('Set the dog\u2019s tail on fire');
    const c = labEngine([labThing('it', 'campfire', [1, 0, 5]), labThing('v', 'woman', [0, 0, 3.5])], { player: [0, 0, 6] });
    expect(mischiefFor(c, undefined, c.world.get('it'))!.id).toBe('ember_flick');
    // looking at an anvil with a candle: nothing to burn, the candle's other trick
    const a = labEngine([labThing('it', 'candle', [0.3, 0, 6]), labThing('x', 'anvil', [0, 0, 4.5])], { player: [0, 0, 6] });
    expect(a.hold('it')).toBe(true);
    a.step();
    expect(mischiefFor(a, a.world.get('it'), a.world.get('x'))?.id).not.toBe('candle_ignite');
  });

  it('replays the same', () => {
    const ends = [0, 1].map(() => {
      const e = labEngine([labThing('it', 'candle', [0.3, 0, 6]), labThing('v', 'woman', [0, 0, 3.5]), labThing('s', 'sofa', [2, 0, 3.5])], { player: [0, 0, 6] });
      e.hold('it');
      e.step();
      const m = mischiefFor(e, e.world.get('it'), e.world.get('v'))!;
      watch(e, m.steps, 'v');
      for (let i = 0; i < 60; i++) e.step();
      return digest(e.world);
    });
    expect(ends[1]).toEqual(ends[0]);
  });
});

describe('the smack is for their behind only', () => {
  /** A point on the front of her, at hip height; her face; her chest. */
  const front = (e: Engine, id: string): Vec3 => {
    const b = buttPoint(e, e.world.get(id)!)!;
    const h = e.world.worldPos(e.world.get(id)!);
    return [2 * h[0] - b[0], b[1], 2 * h[2] - b[2]];
  };

  it('looking at an adult woman\u2019s behind offers the smack, every time', () => {
    for (const yaw of [0, 90, 180, 250]) {
      const e = labEngine([labThing('v', 'woman', [0, 0, 3], { yaw })], { player: [0, 0, 6] });
      const v = e.world.get('v')!;
      const at = buttPoint(e, v)!;
      expect(lookZone(e, v, at), `yaw ${yaw}`).toBe('butt');
      for (let n = 0; n < 5; n++) {
        v.state.pranked = n;
        const m = mischiefFor(e, undefined, v, at)!;
        expect(m.id).toBe('butt_smack');
        expect(m.label).toBe('Smack her ass');
      }
    }
  });

  it('looking anywhere else on her (her face, her chest, the front of her hips, nowhere in particular) never offers it', () => {
    const e = labEngine([labThing('v', 'woman', [0, 0, 3])], { player: [0, 0, 6] });
    const v = e.world.get('v')!;
    const p = e.world.worldPos(v);
    const spots: Array<Vec3 | undefined> = [undefined, front(e, 'v'), [p[0], p[1] + 1.45, p[2] + 0.1], [p[0], p[1] + 1.1, p[2] + 0.12], [p[0], p[1] + 1.1, p[2] - 0.12], [p[0], p[1] + 0.25, p[2] - 0.08]];
    for (const at of spots) {
      if (at) expect(lookZone(e, v, at)).toBeNull();
      for (let n = 0; n < 2 * DIRECT_MISCHIEF.length; n++) {
        v.state.pranked = n;
        expect(mischiefFor(e, undefined, v, at)?.id, `${JSON.stringify(at)} #${n}`).not.toBe('butt_smack');
      }
    }
  });

  it('a child\u2019s behind never gets it (nor anything edgy)', () => {
    for (const word of ['girl', 'boy'].filter((w) => getFigure(w))) {
      const e = labEngine([labThing('v', word, [0, 0, 3])], { player: [0, 0, 6] });
      const v = e.world.get('v')!;
      const at = buttPoint(e, v)!;
      for (let n = 0; n < 6; n++) {
        v.state.pranked = n;
        const m = mischiefFor(e, undefined, v, at);
        expect(DIRECT_MISCHIEF.some((d) => d.id === m?.id), word).toBe(false);
      }
    }
  });

  it('the evil button takes the point: planActions offers the smack on her behind only', () => {
    const e = labEngine([labThing('v', 'woman', [0, 0, 4.5], { yaw: 180 })], { player: [0, 0, 6] });
    const v = e.world.get('v')!;
    expect(planActions(e, 'v', buttPoint(e, v)).evil?.label).toBe('Smack her ass');
    expect(planActions(e, 'v', front(e, 'v')).evil?.label).not.toBe('Smack her ass');
    expect(planActions(e, 'v').evil?.label).not.toBe('Smack her ass');
  });
});

describe('the pranks are library verbs', () => {
  it('call smack_butt from the player plays the button\u2019s smack: yelp, slap back, storm off', () => {
    const e = labEngine([labThing('w', 'woman', [0, 0, 3.5]), labThing('m', 'man', [2.5, 0, 3])], { player: [0, 0, 6] });
    const says: string[] = [];
    e.on((ev) => ev.type === 'say' && says.push(`${ev.id}: ${ev.text}`));
    const w = watch(e, [{ op: 'call', verb: 'smack_butt', roles: { self: 'player', target: 'w' } }], 'w');
    expect(w.evs.filter((x) => x.type === 'warn')).toEqual([]);
    const at = (re: RegExp) => says.findIndex((s) => re.test(s));
    expect(at(/SMACK/)).toBeGreaterThanOrEqual(0);
    expect(at(/^w: EEEK!/)).toBeGreaterThan(at(/SMACK/));
    expect(at(/: OW!/)).toBeGreaterThan(at(/^w: EEEK!/));
    expect(w.evs.some((x) => x.type === 'reach' && x.id === PLAYER_BODY && x.to?.includes('hip'))).toBe(true);
    expect(w.evs.some((x) => x.type === 'anim' && x.id === 'w' && x.name === 'jump')).toBe(true);
  });

  it('someone else does it: they walk up first; every prank verb runs from a call', () => {
    for (const d of DIRECT_MISCHIEF) {
      const victim = victimWords(d).find((w) => getFigure(w))!;
      const e = labEngine([labThing('v', victim, [0, 0, 0]), labThing('m', 'man', [5, 0, 0])], { player: [0, 0, 9] });
      const w = watch(e, [{ op: 'call', verb: d.verb, roles: { self: 'm', target: 'v' } }], 'v');
      expect(w.evs.filter((x) => x.type === 'warn').map((x) => (x as { msg: string }).msg), d.verb).toEqual([]);
      expect(w.evs.some((x) => x.type === 'say' && x.id === 'v'), d.verb).toBe(true);
      expect(victimMoved(w, 'v'), d.verb).toBe(true);
    }
  });

  it('never to a child: the doer thinks better of it', () => {
    const e = labEngine([labThing('g', 'girl', [0, 0, 3.5])], { player: [0, 0, 6] });
    expect(JSON.stringify(prankSteps(e, 'smack_butt', { self: 'player', target: 'g' }))).toMatch(/Not to a kid/);
    const w = watch(e, [{ op: 'call', verb: 'wedgie', roles: { self: 'player', target: 'g' } }], 'g');
    expect(w.evs.some((x) => x.type === 'say' && /Not to a kid/.test(x.text))).toBe(true);
    expect(w.evs.some((x) => x.type === 'say' && x.id === 'g')).toBe(false);
  });
});
