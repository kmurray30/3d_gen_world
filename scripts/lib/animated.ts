/**
 * Is every act in the Phase 1 demo performed, not just said? (design §8.4, "show, don't tell"). Plays every button
 * the player can get on every demo thing (planActions' slots, empty-handed and carrying a few probes), every click
 * act of the set (figure/set-acts.ts) and every offer a standard actor gets on a set word (gen/fill.ts's coverage),
 * each on a fresh engine, and records whether anything visibly moved:
 *
 *  - ANIMATED: a body clip, gesture or reach, a part posed or a mover worked (a lid swings; a light that is drawn
 *    lit or dark counts), a thing moving, turning, tipping, squashing or fading, or a particle effect;
 *  - ONLY-TALK: something was said and nothing moved;
 *  - ONLY-STATE: only states changed that are not drawn;
 *  - NOTHING.
 *
 * The player's own arm pointing at what a button works (engine `gesture`, played beside every poke and button) is
 * left out: it is the same for every act, so it shows nothing of what the act is.
 *
 * Used by scripts/animated-audit.ts (the report) and tests/unit/animated.test.ts (the CI gate).
 */
import '../../src/shared/figure/catalog/index';
import { demoWorld } from '../../src/shared/demo-world';
import { withSetups } from '../../src/shared/engine/setups';
import { Engine, STEP_S, type EngineEvent } from '../../src/shared/engine/index';
import { planActions, runAction, type ActionSlot, type PlannedAction } from '../../src/shared/engine/player-actions';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { ArmsViewmodel, actingHands, carryFor, heldNow } from '../../src/shared/engine/viewmodel';
import { armStance, type ArmStance } from '../../src/shared/figure/arm-stance';
import { movers } from '../../src/shared/structure/joints';
import { footprintRadius } from '../../src/shared/engine/sizing';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { getFigure } from '../../src/shared/figure/items';
import type { Entity, Vec3, World } from '../../src/shared/types';
import { labThing } from '../../src/shared/engine/lab';
import { buttPoint } from '../../src/shared/program/mischief';
import { ACTORS, offersOnWord, standIn } from '../../src/server/gen/fill';
import { SET_WORDS } from '../../src/server/gen/subjects';

export type Verdict = 'ANIMATED' | 'ONLY-TALK' | 'ONLY-STATE' | 'NOTHING';
/**
 * The player's own act as seen in first person on a phone held upright: SEEN when a hand of their body that does
 * something (a reach, a gesture) is drawn inside the view at some moment; VIEW when no hand does, but the body acts
 * with all of itself (a nod, a spin, a stomp: the view is nudged with it, app.ts) or goes somewhere (onto a seat:
 * the view goes with it); UNSEEN when their body is there and nothing of it shows (a hand that does something but
 * never in the view, or a body that only talks); '-' when the act has no body of theirs in it.
 */
export type FirstPerson = 'SEEN' | 'VIEW' | 'UNSEEN' | '-';
/** A phone held upright, as the first-person view sees through it (fov in degrees, vertical). */
export const PHONE_LENS = { fov: 80, aspect: 390 / 664, near: 0.05 };
let phoneStance: ArmStance | null = null;
/** The first-person arms' stance on the phone, for the man the player is in the demo. */
function stanceOnPhone(): ArmStance {
  return (phoneStance ??= armStance(getFigure('man')!, PHONE_LENS));
}
/** How far inside the view's edges a hand must be drawn to count as seen (a share of the half width / height). */
const SEEN_WITHIN = 0.95;

export interface Row {
  /** What was played: `button`, `click` or `offer`. */
  kind: 'button' | 'click' | 'offer';
  /** The thing's word. */
  word: string;
  /** The button's slot and label, the click's number, or the offer's actor and verb. */
  what: string;
  /** What the player carried (buttons). */
  held?: string;
  verdict: Verdict;
  /** The player's own act in first person (buttons and clicks). */
  fp?: FirstPerson;
  /** Why: what moved, else what was said or changed. */
  why: string;
}

/** The demo world, as made once (with the things' setups run). */
let demo: World | null = null;
export function demoWorldOnce(): World {
  demo ??= withSetups(demoWorld('animated', () => null, () => null, 0));
  return demo;
}

/** A fresh engine on the demo world: fixed step, idle life and minds off. */
export function demoEngine(): Engine {
  const e = new Engine(structuredClone(demoWorldOnce()));
  e.fixedStep = true;
  e.idle.enabled = false;
  return e;
}

/** Leave out the player's arm pointing at what a button or a poke works (see the header). */
export function withoutPointing(e: Engine): Engine {
  const x = e as unknown as { gesture: (id: string) => void; playAsPlayer: (steps: unknown, sid: string) => unknown };
  x.gesture = () => {};
  const play = x.playAsPlayer.bind(e);
  x.playAsPlayer = (steps, sid) => (sid.startsWith('gesture_') ? undefined : play(steps, sid));
  return e;
}

const r = (v: number, k = 100) => Math.round(v * k) / k;

/** What is drawn of a thing, coarsely: where it is, how it turns, tips, scales and fades, its part poses and the
 *  transient terms (a hop's offset, a squash, a gesture, a walk clip, a reach, a whirl). */
function looks(e: Engine, x: Entity): string {
  const w = e.world;
  const p = w.worldPos(x);
  const t = w.transient.get(x.id);
  const pose = x.pose ? JSON.stringify(x.pose, (_k, v) => (typeof v === 'number' ? r(v) : v)) : '';
  const tr = t ? [r(t.ofs[0]), r(t.ofs[1]), r(t.ofs[2]), r(t.sq), t.gesture ? `${t.gesture.name}:${r(t.gesture.t, 10)}` : '', t.clip ? `${t.clip.name}:${r(t.clip.phase ?? 0, 10)}` : '', t.ik ? JSON.stringify(t.ik).length : 0, r(t.whirl ?? 0, 1)].join(',') : '';
  return [r(p[0]), r(p[1]), r(p[2]), r(x.yaw ?? 0, 1), r(x.tilt, 1), r(x.scale), r(x.alpha ?? 1), x.hidden ? 'h' : '', x.rot ? x.rot.map((v) => r(v, 1)).join('/') : '', pose, tr].join('|');
}

/** Whether a state key is drawn: a light mover's on or off (a lamp lights up), and the looks (§2.5). */
function drawnState(e: Engine, id: string, key: string): boolean {
  if (['on_fire', 'wet', 'toasted', 'burnt', 'melted', 'frozen', 'broken', 'expression'].includes(key)) return true;
  const x = e.world.get(id);
  // a structure's door, lid or lamp: the view swings or lights it from its state
  if (x?.structure) return movers(x.structure).some((m) => m.key === key) || key === 'door_open';
  if (!key.startsWith('op_')) return false;
  const fig = x ? figureOfEntity(x) : null;
  return !!fig?.parts.find((p) => p.name === key.slice(3))?.mover;
}

/** A recorder: `start` just before the act, `run` to its end, then `verdict` for who did it (the doers: the one
 *  clicked, the actor and the roles of an offer, the player's body and what they work or carry). Only what the
 *  doers (and anything the act made) do counts: a bystander's reaction is not the act being performed. */
export class Watch {
  private readonly last = new Map<string, string>();
  private readonly still = new Set<string>();
  private readonly born = new Set<string>();
  /** Entity id -> what it visibly did. */
  readonly motion = new Map<string, Set<string>>();
  readonly said: Array<{ id: string; text: string }> = [];
  readonly states: Array<{ id: string; text: string }> = [];
  readonly noClip: string[] = [];
  /** First person: whether the player's body was there, whether a hand of it did something, and was in view. */
  private fpBody = false;
  private fpBusy = false;
  private fpSeen = false;
  private on = false;
  constructor(private readonly e: Engine) {
    e.on((ev: EngineEvent) => {
      if (!this.on) return;
      const raw = 'id' in ev ? (ev.id as string | undefined) : undefined;
      const id = raw ? raw.split(/[.@%]/)[0] : '';
      switch (ev.type) {
        case 'say':
          this.said.push({ id: id || 'player', text: ev.text });
          break;
        case 'anim':
          this.note(id, ev.name);
          break;
        case 'reach':
          this.note(id, 'reaches');
          break;
        // a thing carried to another by a move (into a lidless can): seen travelling, even when it was already
        // moving on its own before the button (a held magnet tugging at metal is left out of 'moves')
        case 'arrive':
          if (ev.target && ev.target !== 'player') this.note(id, `goes to ${this.word(ev.target)}`);
          break;
        case 'pose':
          this.note(id, `${ev.part} moves`);
          break;
        case 'effect':
          this.note(id || '*', `effect ${ev.name}`);
          break;
        case 'stateChange':
          if (drawnState(e, ev.id, ev.key)) this.note(id, `${ev.key}=${String(ev.value)}`);
          else this.states.push({ id, text: `${ev.key}=${String(ev.value)}` });
          break;
        case 'remove':
          if (ev.how) this.note(id, `removed (${ev.how})`);
          else this.states.push({ id, text: 'removed' });
          break;
        case 'morph':
          this.note(id, `becomes ${ev.word}`);
          break;
        case 'spawn':
          this.born.add(id);
          break;
        case 'warn':
          if (ev.code === 'NO_CLIP') this.noClip.push(ev.msg);
          break;
      }
    });
  }
  private note(id: string, what: string): void {
    const m = this.motion.get(id) ?? new Set<string>();
    m.add(what);
    this.motion.set(id, m);
  }
  /** Note how everything looks, and what moves on its own (left out from then on): `settle` steps first. */
  start(settle = 10): void {
    for (const x of this.e.world.list()) this.last.set(x.id, looks(this.e, x));
    for (let i = 0; i < settle; i++) {
      this.e.step();
      for (const x of this.e.world.list()) {
        const l = looks(this.e, x);
        if (this.last.get(x.id) !== l) this.still.add(x.id);
        this.last.set(x.id, l);
      }
    }
    this.on = true;
  }
  step(): void {
    this.firstPerson();
    for (const x of this.e.world.list()) {
      if (this.still.has(x.id)) continue;
      const l = looks(this.e, x);
      const was = this.last.get(x.id);
      if (was === undefined) this.born.add(x.id);
      else if (was !== l) this.note(x.id, 'moves');
      this.last.set(x.id, l);
    }
  }
  /** The first-person arms on the phone, as the client draws them (engine/viewmodel.ts). */
  private readonly vm = new ArmsViewmodel();
  /** Whether a hand of the first-person arms that does something is drawn in the view now (as the client draws them). */
  private firstPerson(): void {
    const seen = this.e.world.get(PLAYER_BODY);
    if (seen) this.fpBody = true;
    const acting = seen ? actingHands(seen) : {};
    const item = heldNow(this.e.world);
    const person = getFigure('man')!;
    const both = !!item && !!carryFor(person, person.heightM, item)?.both;
    const now = this.vm.step(stanceOnPhone(), PHONE_LENS, acting, { R: !!item, L: both }, STEP_S);
    const t = Math.tan((PHONE_LENS.fov * Math.PI) / 360);
    for (const side of ['L', 'R'] as const) {
      if (!now.hands[side].acting) continue;
      this.fpBusy = true;
      const h = now.joints[side].hand;
      if (-h[2] < PHONE_LENS.near) continue;
      const q = [h[0] / -h[2] / (t * PHONE_LENS.aspect), h[1] / -h[2] / t];
      if (Math.abs(q[0]) <= SEEN_WITHIN && Math.abs(q[1]) <= SEEN_WITHIN) this.fpSeen = true;
    }
  }
  /** The player's own act in first person, so far. */
  get fp(): FirstPerson {
    if (!this.fpBody) return '-';
    if (this.fpSeen) return 'SEEN';
    return !this.fpBusy && this.motion.has(PLAYER_BODY) ? 'VIEW' : 'UNSEEN';
  }
  /** Run the engine until nothing plays (at most `limit` s), then a moment more. */
  run(limit = 25): number {
    let t = 0;
    while (this.e.busy && t < limit) {
      this.e.step();
      this.step();
      t += STEP_S;
    }
    for (let k = 0; k < 15; k++) {
      this.e.step();
      this.step();
    }
    return t;
  }
  private word(id: string): string {
    if (id === 'player' || id === '*') return id === '*' ? '' : 'player';
    return this.e.world.get(id)?.word ?? id.replace(/_\d+.*$/, '');
  }
  verdict(doers: Iterable<string>): { verdict: Verdict; why: string } {
    const who = new Set(doers);
    const by = (id: string) => who.has(id) || this.born.has(id) || id === '*';
    const did: string[] = [];
    for (const [id, m] of this.motion) if (by(id)) for (const x of m) did.push(`${this.word(id)} ${x}`.trim());
    const bad = this.noClip.length ? ` [NO_CLIP ${this.noClip[0]}]` : '';
    if (did.length) return { verdict: 'ANIMATED', why: [...new Set(did)].slice(0, 4).join('; ') + bad };
    const others = [...this.motion].filter(([id]) => !by(id)).map(([id, m]) => `${this.word(id)} ${[...m][0]}`);
    const also = others.length ? ` (only others move: ${others.slice(0, 2).join('; ')})` : '';
    if (this.said.length) return { verdict: 'ONLY-TALK', why: this.said.slice(0, 2).map((x) => `${this.word(x.id)}: "${x.text.slice(0, 40)}"`).join('; ') + also + bad };
    if (this.states.length) return { verdict: 'ONLY-STATE', why: [...new Set(this.states.map((x) => `${this.word(x.id)} ${x.text}`))].slice(0, 3).join('; ') + also };
    return { verdict: 'NOTHING', why: (also || bad).trim() };
  }
}

/** Put the player on the ground in front of a thing (along the way it faces), looking at it. */
export function standBefore(e: Engine, id: string, behind = false): void {
  const x = e.world.get(id)!;
  const p = e.world.worldPos(x);
  const yaw = ((x.yaw ?? 0) * Math.PI) / 180 + (behind ? Math.PI : 0);
  const d = Math.min(3, footprintRadius(x) + 0.9);
  const pos: Vec3 = [p[0] + Math.sin(yaw) * d, 0, p[2] + Math.cos(yaw) * d];
  e.world.player.pos = pos;
  e.world.player.yaw = Math.atan2(-(p[0] - pos[0]), -(p[2] - pos[2]));
  e.world.player.pitch = 0;
}

/** The things the player can carry as probes while looking at others: food, a weapon, a gadget, a hat, a magnet
 *  a ball, a cup and a bucket. */
export const PROBES = ['slice of bread', 'sword', 'smart phone', 'hat', 'magnet', 'tennis ball', 'cup', 'bucket'];

/** The demo's things the audit looks at: every top-level thing but signs and tables, and what setups put in them. */
export function demoTargets(): Array<{ id: string; word: string }> {
  return demoWorldOnce()
    .entities.filter((x) => x.word !== 'sign' && x.word !== 'table' && !x.local)
    .map((x) => ({ id: x.id, word: x.word }));
}

const SLOTS: ActionSlot[] = ['interact', 'hold', 'use', 'extra', 'evil'];

/** Play one planned button on a fresh engine set up as `prep` leaves it. */
function playButton(prep: () => Engine, slot: ActionSlot, label: string, target: string, at?: (e: Engine) => Vec3 | null): { verdict: Verdict; why: string; fp?: FirstPerson } {
  const e = prep();
  const plan = planActions(e, target, at?.(e));
  const a = plan[slot];
  if (!a?.run || a.label !== label) return { verdict: 'NOTHING', why: `button gone (${a?.label ?? 'none'})` };
  const w = new Watch(e);
  w.start();
  const held = e.world.player.held;
  runAction(e, a.run);
  w.run();
  // the player's body, what they work and what they carry, and what the button names (a thing taken out of another)
  const named = 'id' in a.run ? [a.run.id] : 'onto' in a.run && a.run.onto ? [a.run.onto] : [];
  return { ...w.verdict([PLAYER_BODY, target, ...(held ? [held] : []), ...named]), fp: w.fp };
}

/** Every live button on every demo thing, empty-handed and carrying each probe. */
export function auditButtons(o: { probes?: string[]; empty?: boolean; targets?: Array<{ id: string; word: string }>; slots?: ActionSlot[] } = {}): Row[] {
  const rows: Row[] = [];
  const base = demoWorldOnce();
  const idOf = (word: string) => base.entities.find((x) => x.word === word && !x.parent)?.id ?? base.entities.find((x) => x.word === word)?.id;
  for (const held of [...(o.empty === false ? [] : [undefined]), ...(o.probes ?? PROBES)]) {
    const hid = held ? idOf(held) : undefined;
    if (held && !hid) continue;
    for (const t of o.targets ?? demoTargets()) {
      if (t.id === hid) continue;
      const prep = () => {
        const e = withoutPointing(demoEngine());
        standBefore(e, t.id);
        if (hid) {
          e.hold(hid);
          for (let i = 0; i < 15; i++) e.step();
        }
        return e;
      };
      const plan = planActions(prep(), t.id);
      for (const slot of o.slots ?? SLOTS) {
        const a: PlannedAction | undefined = plan[slot];
        if (!a?.run || a.disabled) continue;
        const v = playButton(prep, slot, a.label, t.id);
        rows.push({ kind: 'button', word: t.word, what: `${slot}: ${a.label}`, ...(held ? { held } : {}), ...v });
      }
      // someone's behind is a button of its own, looked at from behind them (mischief.ts lookZone)
      if (!(o.slots ?? SLOTS).includes('evil')) continue;
      const behind = () => {
        const e = prep();
        standBefore(e, t.id, true);
        return e;
      };
      const butt = (e: Engine) => buttPoint(e, e.world.get(t.id)!);
      const e0 = behind();
      if (!butt(e0)) continue;
      const a = planActions(e0, t.id, butt(e0)).evil;
      if (!a?.run || a.disabled || a.label === plan.evil?.label) continue;
      const v = playButton(behind, 'evil', a.label, t.id, butt);
      rows.push({ kind: 'button', word: t.word, what: `evil (behind): ${a.label}`, ...(held ? { held } : {}), ...v });
    }
  }
  return rows;
}

/** Every click act of every demo thing that has v2 clicks, each in turn after the ones before it. */
export function auditClicks(targets = demoTargets()): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    if (seen.has(t.word)) continue;
    // a structure word stands as a structure, which runs no click act: its interact button is audited instead
    if (demoWorldOnce().entities.find((x) => x.id === t.id)?.structure) continue;
    const fig = getFigure(t.word);
    const n = fig?.act?.v2?.click?.length ?? 0;
    if (!n) continue;
    seen.add(t.word);
    for (let i = 0; i < n; i++) {
      const e = withoutPointing(demoEngine());
      standBefore(e, t.id);
      for (let k = 0; k < i; k++) {
        e.act(t.id);
        for (let s = 0; s < 30 * 30 && e.busy; s++) e.step();
      }
      const w = new Watch(e);
      w.start();
      e.act(t.id, true);
      w.run();
      rows.push({ kind: 'click', word: t.word, what: `click ${i + 1} of ${n}`, ...w.verdict([t.id, PLAYER_BODY]), fp: w.fp });
    }
  }
  return rows;
}

/** Every offer a standard actor (a man; a dog for a quadruped's own verbs) gets on every set word, played with the
 *  library's program on the coverage's cast (gen/fill.ts), stand-ins for roles the offer leaves open. */
export function auditOffers(words: readonly string[] = SET_WORDS): Row[] {
  const rows: Row[] = [];
  for (const word of words) {
    for (const actor of ACTORS) {
      const n = offersOnWord(word, actor).length;
      for (let k = 0; k < n; k++) {
        // a fresh world for each: the coverage's worlds are shared between its offers
        const { offer, engine } = offersOnWord(word, actor)[k];
        if (!offer.ok || offer.verb === 'click') continue;
        const ids: Record<string, string> = { ...offer.roles };
        let prog = engine.programs.choose(engine, offer.verb, ids);
        const shape = prog ?? engine.programs.candidates(offer.verb).find((p) => Object.keys(p.roles).every((r) => r in ids || r === 'item' || r === 'tool'));
        for (const [role, need] of Object.entries(shape?.roles ?? {})) {
          if (ids[role]) continue;
          const w = standIn(need, Object.values(ids).map((id) => engine.world.get(id)?.word ?? ''));
          if (!w) continue;
          engine.world.add(labThing(`stand_${role}`, w, [-1.5, 0, 0]));
          ids[role] = `stand_${role}`;
        }
        prog ??= engine.programs.choose(engine, offer.verb, ids);
        if (!prog) continue;
        if (actor === 'dog' && !(ids.self === 'actor' && prog.roles.self?.rig?.includes('quad'))) continue;
        const w = new Watch(engine);
        w.start();
        try {
          if (!engine.runProgram(prog, ids)) continue;
          w.run();
        } catch (err) {
          rows.push({ kind: 'offer', word, what: `${actor}: ${offer.verb}`, verdict: 'NOTHING', why: `threw: ${(err as Error).message.slice(0, 80)}` });
          continue;
        }
        rows.push({ kind: 'offer', word, what: `${actor}: ${offer.verb}`, ...w.verdict(Object.values(ids)) });
      }
    }
  }
  return rows;
}

/** The rows as a markdown report with counts. */
export function report(title: string, rows: Row[]): string {
  const count = (list: Row[]) => {
    const c: Record<Verdict, number> = { ANIMATED: 0, 'ONLY-TALK': 0, 'ONLY-STATE': 0, NOTHING: 0 };
    for (const x of list) c[x.verdict]++;
    return c;
  };
  const line = (c: Record<Verdict, number>) => `ANIMATED ${c.ANIMATED} · ONLY-TALK ${c['ONLY-TALK']} · ONLY-STATE ${c['ONLY-STATE']} · NOTHING ${c.NOTHING}`;
  const fps: FirstPerson[] = ['SEEN', 'VIEW', 'UNSEEN'];
  const fpLine = (list: Row[]) => fps.map((f) => `${f} ${list.filter((x) => x.fp === f).length}`).join(' · ');
  const out = [`# ${title}`, '', `All ${rows.length}: ${line(count(rows))}`, '', `The player's own act in first person (phone): ${fpLine(rows)}`, ''];
  for (const kind of ['button', 'click', 'offer'] as const) {
    const list = rows.filter((x) => x.kind === kind);
    out.push(`- ${kind}s (${list.length}): ${line(count(list))}`);
  }
  for (const kind of ['button', 'click', 'offer'] as const) {
    const list = rows.filter((x) => x.kind === kind);
    out.push('', `## ${kind}s`, '', '| verdict | first person | thing | act | carrying | why |', '|---|---|---|---|---|---|');
    const order: Verdict[] = ['NOTHING', 'ONLY-STATE', 'ONLY-TALK', 'ANIMATED'];
    const fpOrder: Array<FirstPerson | undefined> = ['UNSEEN', 'VIEW', 'SEEN', '-', undefined];
    for (const x of [...list].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict) || fpOrder.indexOf(a.fp) - fpOrder.indexOf(b.fp))) out.push(`| ${x.verdict} | ${x.fp ?? ''} | ${x.word} | ${x.what.replace(/\|/g, '/')} | ${x.held ?? ''} | ${x.why.replace(/\|/g, '/')} |`);
  }
  return out.join('\n') + '\n';
}
