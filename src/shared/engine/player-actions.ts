/**
 * The player's action buttons (DOM-free, so tests can read them): what each of the four does right now, given what
 * the player looks at and what they carry. The offers (§2.6) say what can be done; this picks one per button, names
 * it in plain words ("Put cheese in toaster"), and says how to do it:
 *
 *  - interact: the thing's own act, the same as clicking it (a poke);
 *  - hold: pick the thing up (the player's `hold`), or put down what they carry;
 *  - use: with something carried, the best verb the looked-at thing takes it in (`insert`: put it in; `eat` by a
 *    creature: feed it), else put it on top of the thing when that is not food and is wider; with empty hands, the thing's best verb of its own that
 *    binds ("Toaster: toast"), else the best the player does to it themselves ("Sit on chair", "Open door", "Eat
 *    toast": a command gives them a body to do it with, body.ts);
 *  - extra: eat what they carry when it is food, else throw it; with empty hands, call a creature over, or what the
 *    player does to the thing themselves when `use` is the thing's own verb.
 *
 * A verb runs as a typed command's `call` step would (logged, undoable, the same programs), with no LLM.
 */
import type { Entity } from '../types';
import type { Engine, ReleaseHow } from './index';
import type { Step2 } from '../program/schema';
import { queryOffers, type Offer } from './offers';
import { topPoint } from './transform';
import { footprintRadius } from './sizing';

export type ActionSlot = 'interact' | 'hold' | 'use' | 'extra';

export type ActionRun =
  | { kind: 'poke'; id: string }
  | { kind: 'hold'; id: string }
  | { kind: 'release'; how: ReleaseHow; onto?: string }
  | { kind: 'steps'; text: string; steps: Step2[] };

export interface PlannedAction {
  label: string;
  /** Shown greyed out (the label says why); nothing to run. */
  disabled?: boolean;
  run?: ActionRun;
}

export type ActionPlan = Partial<Record<ActionSlot, PlannedAction>>;

const CREATURES = new Set(['human', 'humanoid', 'animal']);

/** What a thing is called on a button: its label, lower case unless it is a name ("Rex"). */
export function nameOf(e: Entity): string {
  const l = (e.label || e.word).trim();
  return l === e.word || l.toLowerCase() === e.word.toLowerCase() ? l.toLowerCase() : l;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A verb with a thing carried: how the button says it. */
function withItem(verb: string, item: string, thing: string): string {
  switch (verb) {
    case 'insert':
      return `Put ${item} in ${thing}`;
    case 'eat':
    case 'feed':
      return `Feed ${item} to ${thing}`;
    case 'give':
      return `Give ${item} to ${thing}`;
    case 'pour':
    case 'fill':
      return `${cap(verb)} ${item} into ${thing}`;
    default:
      return `${cap(verb.replace(/_/g, ' '))} ${thing} with ${item}`;
  }
}

const flagsOf = (engine: Engine, e: Entity): readonly string[] => engine.props(e)?.flags ?? [];

/** Whether a program of the verb binds on these roles with nobody missing (an item it needs is there). */
function runnable(engine: Engine, o: Offer): boolean {
  const p = engine.programs.choose(engine, o.verb, o.roles);
  return !!p && Object.keys(p.roles).every((r) => r in o.roles);
}

/** Verbs the player does that no button offers: picking up is the hold button's, and walking up to a thing is not
 *  worth one. */
const NOT_MINE = new Set(['pick_up', 'walk', 'run']);
/** How a button says a verb the player does to a thing, where its plain words don't ("Sit on chair"). */
const MINE: Record<string, string> = { sit: 'sit on', lie_down: 'lie on', climb: 'climb on', stand_on: 'stand on' };

/** The player doing a verb to a thing themselves: the button, and its command ("i sit on the chair"). */
function mine(o: Offer, name: string): PlannedAction {
  const words = MINE[o.verb] ?? o.verb.replace(/_/g, ' ');
  return { label: `${cap(words)} ${name}`, run: { kind: 'steps', text: `i ${words} the ${name}`, steps: [{ op: 'call', verb: o.verb, roles: o.roles }] } };
}

const WHY: Record<string, string> = {
  too_heavy: 'Too heavy to lift',
  too_big: 'Too big to carry',
  unreachable: "Can't reach it",
  busy: 'Someone has it',
  state: "Can't pick that up",
  no_slot: "Can't pick that up",
};

/** Riding something (a horse, a car, a skateboard: ride.ts): the button that gets off it, else null. */
export function getOffAction(engine: Engine): PlannedAction | null {
  const m = engine.mount;
  if (!m) return null;
  const name = nameOf(m);
  if (!engine.steerable) return { label: `Get off ${name}`, disabled: true };
  return { label: `Get off ${name}`, run: { kind: 'steps', text: `i get off the ${name}`, steps: [{ op: 'call', verb: 'dismount', roles: { self: 'player', target: m.id } }] } };
}

/** The four buttons for the player looking at `target` (an entity id, or none). */
export function planActions(engine: Engine, target?: string | null): ActionPlan {
  // riding, the pad steers and the one button gets off
  const off = getOffAction(engine);
  if (off) return { use: off };
  const w = engine.world;
  const held = w.player.held ? w.get(w.player.held) : undefined;
  let thing = target ? w.get(target) : undefined;
  if (thing && (thing.id === held?.id || thing.hidden || thing.local)) thing = undefined;
  const plan: ActionPlan = {};
  const offers = thing ? queryOffers(engine, 'player', { target: thing.id }) : [];
  const tName = thing ? nameOf(thing) : '';
  const creature = !!thing && CREATURES.has(thing.kind);

  // interact: the thing's own act
  plan.interact = thing ? { label: `Interact: ${tName}`, run: { kind: 'poke', id: thing.id } } : { label: 'Interact', disabled: true };

  // hold: pick up, or put down
  if (held) plan.hold = { label: `Drop ${nameOf(held)}`, run: { kind: 'release', how: 'drop' } };
  else if (!thing) plan.hold = { label: 'Pick up', disabled: true };
  else {
    const pick = offers.find((o) => o.verb === 'pick_up');
    if (pick?.ok && !thing.structure) plan.hold = { label: `Pick up ${tName}`, run: { kind: 'hold', id: thing.id } };
    else plan.hold = { label: pick?.why ? WHY[pick.why] ?? "Can't pick that up" : "Can't pick that up", disabled: true };
  }

  // use: what they carry with the thing, else the thing's own best verb
  if (held && thing) {
    const hName = nameOf(held);
    const best = offers.find((o) => o.ok && o.roles.self === thing!.id && o.roles.item === held.id && runnable(engine, o));
    if (best) {
      const text = withItem(best.verb, hName, tName);
      plan.use = { label: text, run: { kind: 'steps', text: text.toLowerCase(), steps: [{ op: 'call', verb: best.verb, roles: best.roles }] } };
    } else if (!creature && (thing.structure || (topPoint(thing) && !flagsOf(engine, thing).includes('edible') && footprintRadius(thing) >= 1.5 * footprintRadius(held)))) {
      plan.use = { label: `Put ${hName} on ${tName}`, run: { kind: 'release', how: 'place', onto: thing.id } };
    }
  } else if (thing && !held) {
    const own = offers.find((o) => o.ok && o.verb !== 'pick_up' && o.roles.self === thing!.id && runnable(engine, o));
    const me = offers.find((o) => o.ok && !NOT_MINE.has(o.verb) && o.roles.self === 'player' && Object.values(o.roles).includes(thing!.id) && runnable(engine, o));
    if (own) {
      const verb = own.verb.replace(/_/g, ' ');
      plan.use = { label: `${cap(tName)}: ${verb}`, run: { kind: 'steps', text: `the ${tName} does ${verb}`, steps: [{ op: 'call', verb: own.verb, roles: own.roles }] } };
    } else if (me) plan.use = mine(me, tName);
    if (own && me && !creature) plan.extra = mine(me, tName);
  }

  // extra: eat or throw what they carry, else call a creature over
  if (held) {
    const edible = flagsOf(engine, held).includes('edible');
    plan.extra = edible ? { label: `Eat ${nameOf(held)}`, run: { kind: 'release', how: 'eat' } } : { label: `Throw ${nameOf(held)}`, run: { kind: 'release', how: 'throw' } };
  } else if (thing && creature) {
    const text = `${tName} comes here`;
    plan.extra = {
      label: `Call ${tName} over`,
      run: { kind: 'steps', text, steps: [{ op: 'move', id: thing.id, to: { rel: 'near', of: 'player', dist: 'close' }, style: 'walk' }] },
    };
  }
  return plan;
}

/** Do a planned action on the engine. `before` runs first for anything that changes the world (an undo point). */
export function runAction(engine: Engine, run: ActionRun, before?: () => void): void {
  if (run.kind === 'poke') {
    engine.poke(run.id);
    return;
  }
  before?.();
  if (run.kind === 'hold') engine.hold(run.id);
  else if (run.kind === 'release') engine.release(run.how, run.onto);
  else {
    const s = engine.open(undefined, run.text, { actor: 'player', verb: 'command' });
    for (const st of run.steps) engine.append(s, st);
    engine.seal(s);
  }
}
