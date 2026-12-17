/**
 * Show, don't tell: every button the player gets on the Phase 1 demo's things (empty-handed and carrying each probe),
 * every click act and every offer a standard actor gets on a set word is visibly performed by whoever does it: a
 * clip, a gesture or a reach, a part or a mover moving, the thing itself moving, or a particle effect. Saying
 * something, or changing a state nobody can see, is not enough (scripts/lib/animated.ts; the report is
 * `npx tsx scripts/animated-audit.ts out.md`). And the player's own part in a button or a click is seen in first
 * person on a phone: a hand of theirs that does something is drawn in the view, or their body's whole-body act dips
 * the view (FirstPerson in scripts/lib/animated.ts).
 */
import { describe, expect, it } from 'vitest';
import { PHONE_LENS, PROBES, auditButtons, auditClicks, auditOffers, demoTargets, type Row } from '../../scripts/lib/animated';
import { ARMS_AHEAD, busyHands, firstPersonAt, gestureBody, handsIntoView, onScreen, type ViewLens } from '../../src/shared/engine/body';
import { SET_WORDS } from '../../src/server/gen/subjects';
import type { Step2 } from '../../src/shared/program/schema';
import { settle, thing, world } from './program-helpers';

const notShown = (rows: Row[]) =>
  rows.filter((r) => r.verdict !== 'ANIMATED' || r.fp === 'UNSEEN').map((r) => `${r.verdict}${r.fp === 'UNSEEN' ? ' (unseen in first person)' : ''}: ${r.word} / ${r.what}${r.held ? ` (carrying ${r.held})` : ''}: ${r.why}`);

/** Each piece in turn, letting the worker's messages through between them (the whole run takes a minute or two). */
async function piecewise<T>(list: readonly T[], fn: (x: T) => Row[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const x of list) {
    rows.push(...fn(x));
    await new Promise((r) => setImmediate(r));
  }
  return rows;
}

describe('every act in the demo is animated', () => {
  for (const held of [undefined, ...PROBES]) {
    it(`buttons, ${held ? `carrying ${held}` : 'empty-handed'}`, async () => {
      const rows = await piecewise(demoTargets(), (t) => auditButtons({ probes: held ? [held] : [], empty: !held, targets: [t] }));
      expect(rows.length).toBeGreaterThan(held ? 150 : 200);
      expect(notShown(rows)).toEqual([]);
    }, 240000);
  }

  it('click acts', async () => {
    const rows = await piecewise(demoTargets(), (t) => auditClicks([t]));
    expect(rows.length).toBeGreaterThan(120);
    expect(notShown(rows)).toEqual([]);
  }, 240000);

  it('offers', async () => {
    const rows = await piecewise(SET_WORDS, (w) => auditOffers([w]));
    expect(rows.length).toBeGreaterThan(800);
    expect(notShown(rows)).toEqual([]);
  }, 240000);
});

describe('a line said standing still comes with a beat of the body (tasks.ts)', () => {
  const anims = (steps: Step2[]) => {
    const e = world(thing('m', 'man'), thing('d', 'dog', [2, 0, 0]), thing('t', 'toaster', [-2, 0, 0]));
    const got: string[] = [];
    e.on((ev) => ev.type === 'anim' && got.push(`${ev.id} ${ev.name}`));
    const s = e.open(undefined, 'talk');
    for (const st of steps) e.append(s, st);
    e.seal(s);
    settle(e);
    return got;
  };

  it('a person nods (or shakes their head at a no), a creature hops, a thing bounces', () => {
    expect(anims([{ op: 'say', id: 'm', text: 'Hello there.' }, { op: 'say', id: 'd', text: 'Woof!' }, { op: 'say', id: 't', text: 'Ding!' }])).toEqual(['m nod', 'd hop', 't bounce']);
    expect(anims([{ op: 'say', id: 'm', text: "No, I can't." }])).toEqual(['m shake_head']);
  });

  it('none beside a motion of its own, or for a line too short to take one', () => {
    expect(anims([{ op: 'par', do: [{ op: 'anim', id: 'm', name: 'wave' }, { op: 'say', id: 'm', text: 'Hi!' }] }])).toEqual(['m wave']);
    expect(anims([{ op: 'say', id: 'm', text: 'Hm.', dur: 0.4 }])).toEqual([]);
  });
});

describe("the player's own act in first person (body.ts)", () => {
  it('the smack on a behind is seen: the hand that does it is drawn in the view', async () => {
    const woman = demoTargets().find((t) => t.word === 'woman')!;
    const rows = auditButtons({ probes: [], targets: [woman], slots: ['evil'] }).filter((r) => r.what.startsWith('evil (behind)'));
    expect(rows.map((r) => r.what)).toEqual(['evil (behind): Smack her ass']);
    expect(rows[0].fp).toBe('SEEN');
  });

  it('a gesture of the body poses its arms (the world only keeps its time), and a busy hand is brought into view', () => {
    const e = world(thing('m', 'man'));
    const s = e.open(undefined, 'point');
    e.append(s, { op: 'anim', id: 'm', name: 'point' });
    e.seal(s);
    for (let i = 0; i < 12; i++) e.step();
    const m = e.world.get('m')!;
    const at = e.world.renderPos(m);
    expect(busyHands(m, at)).toEqual([]);
    const acting = gestureBody(m);
    expect(acting).not.toBe(m);
    expect(busyHands(acting, at).length).toBeGreaterThan(0);
    // looking straight ahead from a man's eye: a hand held low at the hip is brought up into the view, and to its middle
    const lens: ViewLens = { pos: [at[0], 1.6, at[2]], yaw: Math.PI, pitch: 0, ...PHONE_LENS };
    const low: [number, number, number] = [at[0] + 0.4, 0.8, at[2] + 0.5];
    const by = handsIntoView([low], lens);
    const q = onScreen([low[0] + by[0], low[1] + by[1], low[2] + by[2]], lens)!;
    expect(Math.abs(q[0])).toBeLessThan(0.2);
    expect(q[1]).toBeGreaterThan(-0.7);
    expect(onScreen(low, lens)![1]).toBeLessThan(-0.9);
    // and the arms drawn for it keep their hands where they hang when the body does nothing
    expect(firstPersonAt(m, at, lens, ARMS_AHEAD, false)).toEqual(firstPersonAt(m, at, lens, ARMS_AHEAD, true));
  });
});
