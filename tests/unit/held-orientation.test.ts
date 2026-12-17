/**
 * Held things point the right way (figure/hold.ts; design §1.3 "As built: held things point the right way"). A
 * held thing has a grip AND an axis: a blade, a head or a lamp comes out of the fist and swings with the forearm,
 * a cup or a bucket stays open end up, a thing with no handle rests against the fist, beside the body.
 *
 * - The sword: an NPC who picks it up holds it blade forward and down from a hanging arm, winds it up back over her
 *   shoulder and brings it down forward on the man; the player's avatar carries it blade up; in first person it is
 *   up out of the viewmodel's fist; let go, it stands where its grip was.
 * - Every holdable thing in the Phase 1 demo, held by a woman (picked up and swung at a man, every step; carried by
 *   the avatar; held in first person on a phone and a laptop), passes the audit (held-audit.ts): its business end
 *   points away from the hand and the right way up, an opening faces up, it is clear of her body and the ground,
 *   and in first person it is on screen and under half of it. The exceptions are listed, each with why.
 * - Every thing in the catalog that is held by a handle or as a tool points away and the right way up, carried in
 *   third person and held in first person.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { auditHeldStatic, auditWord, holdables, type Finding } from './held-audit';
import { demoWords } from '../../src/shared/demo-world';
import { figureFor, figureKeys, getFigure, registerFigure } from '../../src/shared/figure/items';
import { figureProps } from '../../src/shared/props/figureProps';
import { holdSpec, heldPlacement } from '../../src/shared/figure/hold';
import { anchorByName } from '../../src/shared/figure/anchors';
import { apply } from '../../src/shared/figure/math';
import { anchorWorld } from '../../src/shared/figure/pose';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { STEP_S, type Engine } from '../../src/shared/engine/index';
import { LIBRARY } from '../../src/shared/program/library';
import { armsFigure } from '../../src/client/render/figure/arm-stance';
import type { Step2 } from '../../src/shared/program/schema';
import type { Vec3 } from '../../src/shared/types';

registerFigure(armsFigure(figureFor('woman')!));

/**
 * The audit's findings in the demo that are not about how a thing is held: the strike's arm path takes the fist
 * up beside the face, and a thing that hangs from a bail (a lantern, a bucket) or a long snake held by its middle
 * hangs into the head there. Fixing them is the strike's arm path, not the hold.
 */
const KNOWN = ['snake | strike | clear of the body', 'lantern | strike | clear of the body', 'bucket | strike | clear of the body'];

const key = (f: Finding) => `${f.word} | ${f.where.replace(/,? step \d+/, '').replace(/ \(.*\)$/, '')} | ${f.check}`;

function command(e: Engine, steps: Step2[], each?: () => void): void {
  const s = e.open(undefined, 'test');
  for (const st of steps) e.append(s, st);
  e.seal(s);
  for (let t = 0; e.busy && t < 40; t += STEP_S) {
    e.step();
    each?.();
  }
}

/** The sword's tip and grip in the world, and the holder's facing axes. */
function sword(e: Engine): { tip: Vec3; grip: Vec3; fwd: Vec3 } {
  const w = e.world.get('w')!, s = e.world.get('s')!;
  const wf = figureFor('woman')!, sf = figureFor('sword')!;
  const hp = heldPlacement(w, wf, anchorByName(wf, s.anchor!.slice(1))!, s, sf)!;
  const at = e.world.worldPos(s);
  const pt = (q: Vec3): Vec3 => {
    const r = apply(hp.R, q);
    return [at[0] + r[0], at[1] + r[1], at[2] + r[2]];
  };
  const a = ((w.yaw ?? 0) * Math.PI) / 180;
  return { tip: pt(hp.spec.end!), grip: pt(hp.grip), fwd: [Math.sin(a), 0, Math.cos(a)] };
}

describe('held things point the right way', () => {
  it('the sword: blade out of the fist, wound up back over the shoulder, brought down forward', () => {
    expect(holdSpec(figureFor('sword')!)?.style).toBe('swing');
    const e = labEngine([labThing('w', 'woman', [0, 0, 0]), labThing('s', 'sword', [0.3, 0, 0.5]), labThing('m', 'man', [0, 0, 2.5], { yaw: 180 })], { programs: LIBRARY });
    command(e, [{ op: 'call', verb: 'pick_up', roles: { self: 'w', item: 's' } } as Step2]);
    expect(e.world.get('s')!.anchor).toBe('@handR');
    // from an arm hanging at her side: forward and a little down, never point-down through her legs
    let { tip, grip, fwd } = sword(e);
    const d = (u: Vec3, v: Vec3) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const along = (u: number[], f: Vec3) => u[0] * f[0] + u[1] * f[1] + u[2] * f[2];
    expect(along(d(tip, grip), fwd)).toBeGreaterThan(0.5);
    expect(tip[1]).toBeGreaterThan(0.2);
    // the strike: at some point the blade is back over her shoulder (the wind-up), and at the blow forward of her
    let back = 0, forward = 0, high = 0;
    command(e, [{ op: 'call', verb: 'strike', roles: { self: 'w', target: 'm', tool: 's' } } as Step2], () => {
      ({ tip, grip, fwd } = sword(e));
      back = Math.min(back, along(d(tip, grip), fwd));
      forward = Math.max(forward, along(d(tip, grip), fwd));
      high = Math.max(high, tip[1]);
    });
    expect(back).toBeLessThan(-0.4);
    expect(forward).toBeGreaterThan(0.6);
    expect(high).toBeGreaterThan(1.8);
    // let go, it stands where its grip was, as it stands on a table (no jump to where its turned feet were)
    ({ grip } = sword(e));
    e.world.detach('s');
    const s = e.world.get('s')!;
    const sf = figureFor('sword')!;
    const g = anchorWorld(s, sf, holdSpec(sf)!.grip).at;
    expect(Math.hypot(s.pos[0] + g[0] - grip[0], s.pos[1] + g[1] - grip[1], s.pos[2] + g[2] - grip[2])).toBeLessThan(0.01);
  });

  it('every holdable thing in the Phase 1 demo is held right, by an NPC, the avatar and the first-person hands', () => {
    const words = holdables(demoWords());
    expect(words.length).toBeGreaterThan(40);
    const found = new Set<string>();
    const lines: string[] = [];
    for (const w of words) for (const f of auditWord(w)) {
      found.add(key(f));
      lines.push(`${f.word} | ${f.where} | ${f.check} | ${f.detail}`);
    }
    // nothing new, and every exception still there (a fixed one comes off the list)
    expect(lines.filter((l) => !KNOWN.some((k) => found.has(k) && key(parse(l)) === k))).toEqual([]);
    expect(KNOWN.filter((k) => !found.has(k))).toEqual([]);
  }, 180_000);

  it('every thing in the catalog held by a handle or as a tool points away from the hand and the right way up', () => {
    const words = figureKeys().filter((k) => {
      const f = getFigure(k);
      return f && f.rig === 'prop' && figureProps(k)?.flags.includes('holdable') && holdSpec(f);
    });
    expect(words.length).toBeGreaterThan(80);
    const wrong = words.flatMap((w) => auditHeldStatic(w)).filter((f) => f.check === 'points away' || f.check === 'right way up');
    expect(wrong.map((f) => `${f.word} | ${f.where} | ${f.check} | ${f.detail}`)).toEqual([]);
  }, 180_000);
});

function parse(line: string): Finding {
  const [word, where, check, detail] = line.split(' | ');
  return { word, where, check: check as Finding['check'], detail };
}
