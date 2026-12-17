/**
 * Death (design "As built (dead is dead)"): a living thing that loses a vital part (its head, its neck, its torso or
 * its pelvis: cut in half) is dead, `state.dead`, a lasting state saved with the world, in the digest and replayed
 * like any other. It is not knocked out (that is temporary): nothing brings it round on its own. The body falls and
 * stays down; it has no mind, no idle life, no goals; it drops what it held; a step that would have it act (speak,
 * gesture, walk, reach, use, pose itself, make a face) is passed over, and a call with it as the actor fails, a
 * bystander saying so once per command. It can still be acted on: struck, poked (it wobbles), thrown or slid. Its
 * head is a thing of its own that stays off (clicking it no longer puts it back). Only a command's own `set state
 * {dead:false}` revives it, and only when no vital part is off.
 *
 * Bystanders react when someone dies near them (people scream and run, animals start and run), and whoever stood
 * over it with something in hand says a line. All of it runs in the engine's own scripts, drawn from seeded
 * streams in id order, so a replay does the same at the same tick.
 */
import type { Entity } from '../types';
import type { Engine } from './index';
import type { Script } from './scheduler';
import type { Step2 } from '../program/schema';
import { figureOfEntity } from './transform';
import { kindOf } from '../figure/kinds';
import { PLAYER_BODY } from './body';
import { handsOf } from './hands';

/** The parts a living thing cannot do without. */
export const VITAL_KINDS: ReadonlySet<string> = new Set(['head', 'neck', 'torso', 'pelvis']);
const LIVING = new Set(['human', 'humanoid', 'animal']);
const PEOPLE = new Set(['human', 'humanoid']);
/** Anims a dead body can still be put through by something else (it is shaken, spun, bounced): not its own moves. */
const PHYSICAL_ANIMS: ReadonlySet<string> = new Set(['shake', 'wobble', 'spin', 'bounce', 'fall_over', 'pulse', 'whirl']);
/** How far bystanders react to a death, metres, and at most how many. */
const FRIGHT_M = 10;
const MAX_FRIGHTENED = 4;
/** How close whoever did it stood. */
const KILLER_M = 3.5;

export const isDead = (e: Entity | null | undefined): boolean => e?.state.dead === true;
/** Knocked out or dead: lying there, doing nothing of its own. */
export const isDown = (e: Entity | null | undefined): boolean => e?.state.knocked_out === true || e?.state.dead === true;

/** Whether a thing can die: a living creature (not the player's own body). */
export function canDie(engine: Engine, e: Entity): boolean {
  return e.id !== PLAYER_BODY && LIVING.has(e.kind) && (engine.props(e)?.flags ?? []).includes('alive');
}

/** Whether the piece `pieceId` that just came off `owner` was vital to it (its head, neck, torso or pelvis). */
export function vitalLoss(engine: Engine, owner: Entity, pieceId: string): boolean {
  const piece = engine.world.get(pieceId);
  const fig = figureOfEntity(owner);
  if (!piece || !fig || isDead(owner) || !canDie(engine, owner)) return false;
  const k = kindOf(fig, String(piece.state.piece));
  return !!k && VITAL_KINDS.has(k);
}

/** Whether a vital part of `e` is off (it cannot be brought back to life without it). */
export function missingVital(e: Entity): boolean {
  const fig = figureOfEntity(e);
  if (!fig) return false;
  for (const [k, v] of Object.entries(e.state)) {
    if (v !== true || !k.startsWith('off_')) continue;
    const kind = kindOf(fig, k.slice(4));
    if (kind && VITAL_KINDS.has(kind)) return true;
  }
  return false;
}

/** Whether a step would have the dead thing `id` act by itself (speak, gesture, walk, reach, use, pose, a face). */
export function deadSkips(engine: Engine, step: Step2, id: string): boolean {
  if (!isDead(engine.world.get(id))) return false;
  switch (step.op) {
    case 'say':
    case 'reach':
    case 'use':
    case 'pose':
      return true;
    case 'anim':
      return !PHYSICAL_ANIMS.has(step.name);
    case 'move':
      // thrown or slid along by someone: yes; walking, running or hopping there: no
      return step.style !== 'arc' && step.style !== 'slide';
    case 'set':
      return !!(step.face || step.expression) && !step.state && step.scale === undefined && step.tilt === undefined && !step.word && !step.params;
    default:
      return false;
  }
}

/** The dead a command was already told about, by its root script. */
const told = new WeakMap<Script, Set<string>>();

/** A people's word for a thing in a line: its label, else its word. */
function nameOf(e: Entity): string {
  return (e.label || e.word).replace(/_[0-9]+$/, '').replace(/_/g, ' ').toLowerCase();
}

/** Whether `x` is a living thing up and about (not dead, out, asleep or frozen). */
function awake(engine: Engine, x: Entity): boolean {
  return LIVING.has(x.kind) && !x.local && !x.hidden && x.id !== PLAYER_BODY && !isDown(x) && x.state.asleep !== true && x.state.frozen !== true && (engine.props(x)?.flags ?? []).includes('alive');
}

/** Living things up and about near `e`, nearest first (ties by id). */
function around(engine: Engine, e: Entity, m: number): Array<{ x: Entity; d: number }> {
  const at = engine.world.worldPos(e);
  const out: Array<{ x: Entity; d: number }> = [];
  for (const x of engine.world.entities.values()) {
    if (x.id === e.id || !awake(engine, x)) continue;
    const p = engine.world.worldPos(x);
    const d = Math.hypot(p[0] - at[0], p[2] - at[2]);
    if (d <= m) out.push({ x, d });
  }
  return out.sort((a, b) => a.d - b.d || (a.x.id < b.x.id ? -1 : a.x.id > b.x.id ? 1 : 0));
}

/**
 * A command asked the dead `id` to do something: it does not, and the nearest person up and about says so (once per
 * command and body); with nobody near, nothing is said.
 */
export function refuseDead(engine: Engine, script: Script, id: string): void {
  const root = script.root;
  let set = told.get(root);
  if (!set) told.set(root, (set = new Set()));
  if (set.has(id)) return;
  set.add(id);
  const e = engine.world.get(id);
  if (!e) return;
  const who = around(engine, e, 15).find((o) => PEOPLE.has(o.x.kind))?.x;
  if (!who) return;
  engine.run([{ op: 'say', id: who.id, text: `I don't think the ${nameOf(e)} is getting up.`, dur: 2 }], `rule_dead_say_${engine.nextKey()}`);
}

/**
 * `e` has just died (its `dead` state was set by the script `by`): whatever it was doing stops (but `by`'s own
 * command), its goals and mind go, what it held falls, a seated body slides off its seat, a puff of paper scraps
 * goes up, and those near react.
 */
export function onDeath(engine: Engine, e: Entity, by: Script | null): void {
  const id = e.id;
  engine.scheduler.drop(id, by ?? undefined);
  // its mind's intent stops at once (a goal's run, with the goal, below)
  for (const sid of [...(engine.involved.get(id) ?? [])].sort()) if (sid.startsWith('mind_') && sid !== by?.root.id) engine.scheduler.cancel(sid);
  engine.agenda.stop(id);
  engine.minds.forget(id);
  engine.idle.forget(id);
  const h = handsOf(engine, id);
  const held = [h.r, h.l, h.both, h.mouth].filter((x): x is string => !!x).sort();
  const parent = e.parent ? engine.world.get(e.parent) : undefined;
  // held by someone (a cat in a girl's arms), it stays held; on a seat or a saddle, it slides off
  const falls = !!parent && !LIVING.has(parent.kind) && parent.id !== PLAYER_BODY;
  const drops = [...new Set(held)].map((x) => ({ op: 'drop' as const, id: x }));
  if (drops.length || falls) engine.run([{ op: 'par', do: [...drops, ...(falls ? [{ op: 'drop' as const, id }] : [])] }], `rule_dead_drop_${engine.nextKey()}`);
  engine.emit({ type: 'effect', key: `dead:${id}:${engine.nextKey()}`, name: 'dust', id, dur: 0.9 });
  react(engine, e, by);
}

/** Those near a death react: whoever did it says a line; people scream and run, animals start and run. */
function react(engine: Engine, dead: Entity, by: Script | null): void {
  const rng = engine.rngFor('death', dead.id);
  const pick = (arr: readonly string[]) => arr[Math.floor(rng() * arr.length) % arr.length];
  const near = around(engine, dead, FRIGHT_M);
  // whoever stood over it with something in hand did it
  const killer = near.find((o) => o.d <= KILLER_M && PEOPLE.has(o.x.kind) && (() => { const h = handsOf(engine, o.x.id); return !!(h.r || h.l || h.both); })())?.x;
  // everyone near remembers it, and who did it: the one standing over it, else whoever's command it was
  engine.memory.sawDeath(dead, killer?.id ?? engine.memory.whoOf(by?.cause ?? engine.cause(), dead.id), near.map((o) => o.x));
  if (killer) engine.run([{ op: 'say', id: killer.id, text: pick(['Oops.', 'Whoops!', 'Oh dear.', 'Ta-da!', 'That went well.']), dur: 1.6, delay: 0.6 }], `rule_dead_killer_${engine.nextKey()}`);
  let n = 0;
  for (const { x } of near) {
    if (x === killer || n >= MAX_FRIGHTENED) continue;
    // one busy with a command, or a goal, is left to it; one that cannot walk just looks scared
    if (!engine.actorIdle(x.id) || engine.agenda.running(x.id)) continue;
    n++;
    const person = PEOPLE.has(x.kind);
    const fright: Step2[] = person
      ? [{ op: 'set', id: x.id, expression: 'scared' }, { op: 'say', id: x.id, text: pick(['Aaah!', 'Eek!', 'Yikes!', 'Oh no!', 'Help!']), dur: 1.4 }, { op: 'anim', id: x.id, name: 'scared' }]
      : [{ op: 'anim', id: x.id, name: 'hop' }];
    const steps: Step2[] = [{ op: 'par', do: fright }];
    if (engine.minds.eligible(x)) steps.push({ op: 'move', id: x.id, to: { rel: 'away', of: dead.id, dist: 'far' }, speed: 'run' });
    // idle life leaves it be meanwhile (as after a command)
    engine.idle.lastScripted.set(x.id, engine.time);
    const s = engine.openMind(`rule_fright_${x.id}_${engine.nextKey()}`, x.id);
    for (const st of steps) engine.append(s, st);
    engine.seal(s);
  }
}
