/**
 * The 1b audit's bugs (design §8.3), each with a test of the new behaviour, and coded warnings with causes (§1.6,
 * §2.4): every warning names a code, every event carries what led to it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import { WARN_CODES, isOutcome } from '../../src/shared/engine/codes';
import { figureFor, getFigure, withFigures } from '../../src/shared/figure/items';
import { A, withAct } from '../../src/shared/figure/act';
import { StepSchema, clampsIn } from '../../src/shared/schema';
import type { Figure } from '../../src/shared/figure/types';
import type { Entity, World } from '../../src/shared/types';
import { runAct, unreviewed } from '../../scripts/lib/act-lab';
import { emptyWorld, res, spawn } from '../helpers';

function thing(id: string, word: string, pos: [number, number, number] = [0, 0, 0]): Entity {
  const f = getFigure(word)!;
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind: 'object', solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0 };
}

function engineWith(...entities: Entity[]): { e: Engine; events: EngineEvent[] } {
  const w: World = { slug: 't', rev: 1, player: { pos: [0, 0, 6], yaw: 0, pitch: 0 }, entities, createdAt: 0 };
  const e = new Engine({ ...w, seed: 3 });
  e.idle.enabled = false;
  const events: EngineEvent[] = [];
  e.on((ev) => events.push(ev));
  return { e, events };
}

const run = (e: Engine, s: number) => {
  for (let t = 0; t < s; t += 0.05) e.update(0.05);
};
const warns = (events: EngineEvent[]) => events.filter((ev): ev is Extract<EngineEvent, { type: 'warn' }> => ev.type === 'warn');

describe('coded warnings and causes', () => {
  it('every warning names a code from codes.ts', () => {
    const { e, events } = engineWith(thing('t', 'teddy bear'));
    // a step that does not parse, a missing target, a clamped number and a full world
    e.prepareAct(e.world.get('t')!, [{ op: 'jump' } as never, A.remove('ghost'), A.pose('arm', { rot: [2000, 0, 0] })]);
    const small = new Engine({ ...emptyWorld(), entities: [], seed: 1 });
    const ev2: EngineEvent[] = [];
    small.on((ev) => ev2.push(ev));
    (small.world as unknown as { cap: number }).cap = 0;
    for (let i = 0; i < 300 && !warns(ev2).length; i++) small.spawn(spawn(`s${i}`, 'rock'));
    const all = [...warns(events), ...warns(ev2)];
    expect(all.map((w) => w.code)).toEqual(expect.arrayContaining(['STEP_SKIPPED', 'CLAMPED', 'WORLD_FULL']));
    for (const w of all) expect(WARN_CODES).toContain(w.code);
  });

  it('a clamped number warns CLAMPED with its path; a dropped tuple too; a number left alone does not', () => {
    const raw = { op: 'par', do: [{ op: 'pose', id: 'self', part: 'ball', rot: [-4000, 0, 0], dur: '0.5' }, { op: 'pose', id: 'self', part: 'x', move: [0, '0.5h', 0] }] };
    const parsed = StepSchema.parse(raw);
    // the measure-like "0.5h" is not a number: today's parser drops the whole move and plays the pose without it
    expect(clampsIn(raw, parsed)).toEqual(['do.0.rot.0: -4000 -> -1080', 'do.1.move: [0,"0.5h",0] dropped']);
    const dropped = { op: 'pose', id: 'self', part: 'x', rot: [0, 'up'] };
    expect(clampsIn(dropped, StepSchema.parse(dropped))).toEqual(['rot: [0,"up"] dropped']);
    const fine = { op: 'pose', id: 'self', part: 'x', rot: [90, 0, 0], dur: 0.4 };
    expect(clampsIn(fine, StepSchema.parse(fine))).toEqual([]);
  });

  it("a click's events carry its cause: the act's command, the thing, the verb; a door it swings carries it on", () => {
    const { e, events } = engineWith(thing('f', 'refrigerator'));
    e.act('f');
    run(e, 4);
    const own = events.filter((ev) => ev.type !== 'scriptDone');
    expect(own.length).toBeGreaterThan(2);
    const cmd = own[0].cause.cmd;
    expect(cmd).toMatch(/^act_f_/);
    for (const ev of own) expect(ev.cause).toEqual({ cmd, actor: 'f', verb: 'click' });
    // the door the click operated moved in a script of its own, under the click's cause
    expect(own.some((ev) => ev.type === 'pose')).toBe(true);
  });

  it('a typed command is the player’s; a poke has its own cause; a reaction to an event inherits it', () => {
    const { e, events } = engineWith();
    const s = e.open(undefined, undefined, { actor: 'player', verb: 'command' });
    e.append(s, { op: 'spawn', ref: 'box', word: 'rock', at: { rel: 'near', of: 'player' } }, { words: { rock: res('rock') } });
    e.append(s, { op: 'effect', name: 'fire', id: 'box', dur: 0.5, loop: true });
    e.append(s, { op: 'set', id: 'box', state: { on_fire: true } });
    // the command's water puts it out: the kernel's steam carries the command's cause
    e.append(s, { op: 'effect', name: 'water_spray', id: 'box', dur: 1 });
    e.seal(s);
    run(e, 3);
    const steam = events.find((ev) => ev.type === 'effect' && ev.name === 'steam');
    expect(steam?.cause).toEqual({ cmd: s.id, actor: 'player', verb: 'command' });
    expect(events.find((ev) => ev.type === 'spawn')?.cause).toEqual({ cmd: s.id, actor: 'player', verb: 'command' });
    e.poke('box');
    const poke = events.find((ev) => ev.type === 'poke');
    expect(poke?.cause).toMatchObject({ actor: 'box', verb: 'poke' });
    expect(poke?.cause.cmd).toMatch(/^rule_poke_/);
  });
});

describe('audit bugs (§8.3)', () => {
  it('refs survive between clicks: the package’s second click sinks the teddy its first click brought, no STEP_SKIPPED', () => {
    const { e, events } = engineWith(thing('p', 'package'));
    e.act('p');
    run(e, 3);
    const teddy = e.world.list().find((x) => x.word === 'teddy bear');
    expect(teddy).toBeDefined();
    e.act('p');
    run(e, 3);
    expect(e.world.has(teddy!.id)).toBe(false);
    expect(warns(events).filter((w) => !isOutcome(w.code))).toEqual([]);
  });

  it('a step whose target is gone is skipped loudly, not silently', () => {
    const { e, events } = engineWith(thing('p', 'package'));
    const steps = e.prepareAct(e.world.get('p')!, [A.remove('gift', 'sink'), A.attach('self', 'nobody')]);
    expect(steps).toEqual([]);
    expect(warns(events).map((w) => w.code)).toEqual(['STEP_SKIPPED', 'STEP_SKIPPED']);
  });

  it('a step on an empty socket notes EMPTY (an outcome)', () => {
    const { e, events } = engineWith(thing('t', 'toaster'));
    expect(e.prepareAct(e.world.get('t')!, [A.anim('hop', 1, 'self.slot1')])).toEqual([]);
    expect(warns(events).map((w) => w.code)).toEqual(['EMPTY']);
  });

  it('"the constitution" draws the constitution', () => {
    expect(figureFor('the constitution')?.key).toBe('the constitution');
    expect(figureFor('The Constitution')?.key).toBe('the constitution');
    // a leading article still comes off words that have no such entry
    expect(figureFor('a toaster')?.key).toBe('toaster');
    expect(figureFor('the dog')?.key).toBe('dog');
  });

  it('a validation run leaves getFigure(word) unchanged: the harness sees its variant through an overlay', () => {
    const stock = getFigure('toaster')!;
    const variant: Figure = withAct({ ...stock, parts: stock.parts.map((p) => ({ ...p })), heightM: stock.heightM * 2 }, { click: [[A.say('variant', 1)]] });
    let seen: Figure | null = null;
    const lab = runAct(variant, 1, () => {
      seen = getFigure('toaster');
    });
    expect(seen).toBe(variant);
    expect(lab.events).toContain('say: variant');
    expect(getFigure('toaster')).toBe(stock);
    expect(figureFor('toaster')).toBe(stock);
    // pieces of an overlay figure are its own, and never cached for the stock word
    const pieceKey = `toaster#${stock.parts.find((p) => p.parent)!.name}`;
    const stockPiece = getFigure(pieceKey);
    const inRun = withFigures([variant], () => getFigure(pieceKey));
    expect(inRun).not.toBe(stockPiece);
    expect(getFigure(pieceKey)).toBe(stockPiece);
  });

  it('check-catalog fails on a coded warning outside its baseline, which holds the nine clamped acts', () => {
    const base = JSON.parse(fs.readFileSync(path.resolve('scripts/check-catalog.baseline.json'), 'utf8')) as { allowed: string[] };
    expect(base.allowed).toHaveLength(9);
    expect(base.allowed.every((k) => k.split('|')[1] === 'CLAMPED')).toBe(true);
    const mvp = new Set((JSON.parse(fs.readFileSync(path.resolve('scripts/mvp-set.json'), 'utf8')) as Array<{ word: string }>).map((w) => w.word));
    expect(base.allowed.filter((k) => mvp.has(k.split('|')[0]))).toEqual([]);
    // a new clamp fails; a reviewed one and an outcome do not
    const fig = withAct({ ...getFigure('teddy bear')!, key: 'clamp test' }, { click: [[A.pose('body', { rot: [0, 0, 2000] })]] });
    const lab = runAct(fig);
    expect(lab.warns.map((w) => w.code)).toEqual(['CLAMPED']);
    expect(unreviewed('clamp test', lab.warns, new Set())).toHaveLength(1);
    expect(unreviewed('clamp test', lab.warns, new Set(['clamp test|CLAMPED|click 1']))).toEqual([]);
    expect(unreviewed('x', [{ code: 'EMPTY', msg: '', at: 'click 1' }], new Set())).toEqual([]);
  });

  it('npm test runs check-catalog, and CI runs typecheck, vitest and check-catalog on every push', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.test).toContain('check-catalog');
    expect(pkg.scripts['check-catalog']).toContain('--all');
    const ci = fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');
    expect(ci).toMatch(/on:\s*\n\s*push:/);
    for (const step of ['npm run typecheck', 'npx vitest run', 'npm run check-catalog']) expect(ci).toContain(step);
  });
});
