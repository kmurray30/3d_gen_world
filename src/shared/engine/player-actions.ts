/**
 * The player's action buttons (DOM-free, so tests can read them): what each of the five does right now, given what
 * the player looks at and what they carry. Every button has ONE fixed purpose and is always there (universal rule
 * 21): what changes is what it does it to, never what kind of thing it does. With nothing to do it is greyed out.
 *
 *  - hold (`hands`): the hands. Empty: pick up the thing looked at ("Take toast out of toaster" when it is in
 *    something; what is in a thing comes out of it before the thing itself is lifted). Full: put what is
 *    carried down where they look ("Put cup on table" on a surface, else "Put down cup" on the floor there), or
 *    hand it to someone looked at ("Give cup to man": out of the player's hands into theirs).
 *  - interact (`place`): what the thing looked at does where it stands, with empty or full hands: its own verbs
 *    (make toast, start the microwave, roll), what the player does to it themselves (sit, open, switch the lamp,
 *    ride, shake hands, pet, wake someone knocked out), else its click act (a poke).
 *  - use (`tool`): what is HELD, used: on the thing looked at (put it in, feed it, pour it on, light it, hit with
 *    it, pull with a magnet, put a hat on, photograph), else by itself (eat, drink, read, call, pour out,
 *    swing). Nothing in the hands, nothing to use: a thing's tool acts are never offered while it is only looked
 *    at (universal rule 18, tool.ts).
 *  - extra: throw what is held (`throw`: at the thing looked at, else the way they look); with empty hands, the
 *    thing's second act where it stands (`place`: open the car one rides, call a creature over).
 *  - evil (`mischief`): the mean-but-funny one (program/mischief.ts), and nothing else.
 *
 * Each candidate is made with its kind (`does`) where it is thought up, and a slot only ever takes its own kind:
 * `SLOT_DOES` is the whole table. The offers (§2.6) and the verb library say what can be done; the labels say in
 * plain English exactly what a press will do ("Put cheese in toaster", "Hit man with sword").
 *
 * Whatever is aimed goes where the player looks (universal rule 19, aim.ts): `at` is the world point the crosshair
 * is on; putting down, throwing, pouring and putting in carry it to the engine as a logged input.
 *
 * A verb runs as a typed command's `call` step would (logged, undoable, the same programs), with no LLM. Picking up,
 * putting down and eating what is carried go through the engine's own hold and release, with no body.
 *
 * Everything is done from where the player stands (engine/body.ts): only things within REACH_M get buttons beyond
 * interact, nothing walks the player over, and what does not have the player do it themselves (a thing's own verb,
 * a held magnet or phone) runs beside a gesture of their arm at the thing (`at`).
 */
import type { Entity, Vec3 } from '../types';
import { isDead, isDown } from './death';
import { throwSeconds, type Engine, type ReleaseHow } from './index';
import type { Step2 } from '../program/schema';
import { queryOffers, moverOf, moverOn, type Offer } from './offers';
import { figureOfEntity, topHeight, topPoint } from './transform';
import { footprintRadius } from './sizing';
import { anchorSetOf, itemExtents } from '../program/rel';
import { partKinds, familyOf } from '../figure/kinds';
import { PLAYER_BODY, REACH_M } from './body';
import { mischiefFor } from '../program/mischief';
import { fillOf, isLiquidContainer, isWaterSource, nearestWater } from '../sim/liquids';
import { flameLit, isFlameSource } from '../sim/flame';
import type { Props } from '../props/schema';
import { fizzleSteps, outOfOrder } from '../sim/appliances';
import { SOCIAL_VERBS, remembers } from '../mind/memory';
import { TOOL_ROLES, worksInPlace } from './tool';
import { besideToward, lookGround } from './aim';

export type ActionSlot = 'interact' | 'hold' | 'use' | 'extra' | 'evil';

export type ActionRun =
  | { kind: 'poke'; id: string }
  | { kind: 'hold'; id: string }
  /** `then`: what follows once a thing thrown at `onto` gets there (it is hit). */
  /** `at`: the world point looked at, which it is put down at or thrown to (aim.ts). */
  | { kind: 'release'; how: ReleaseHow; onto?: string; at?: Vec3; then?: Step2[] }
  /** Pick a thing up and eat it at once (food looked at with empty hands). */
  | { kind: 'eat'; id: string }
  /** `at`: what the player's arm gestures at while it runs, when the steps do not have them do it themselves. */
  /** `aim`: the world point looked at, where what the steps pour, spill or drop in lands (aim.ts). */
  | { kind: 'steps'; text: string; steps: Step2[]; at?: string; aim?: Vec3 };

/** What kind of thing an action is: the hands (pick up, take out, put down), what a thing does where it stands,
 *  what is held used as a tool, a throw of what is held, or mischief. */
export type ActionDoes = 'hands' | 'place' | 'tool' | 'throw' | 'mischief';

/** The one table of which kinds each button carries (universal rule 21): a button never does another kind. */
export const SLOT_DOES: Readonly<Record<ActionSlot, readonly ActionDoes[]>> = {
  hold: ['hands'],
  interact: ['place'],
  use: ['tool'],
  extra: ['throw', 'place'],
  evil: ['mischief'],
};

export interface PlannedAction {
  /** Its kind (see `SLOT_DOES`). */
  does: ActionDoes;
  label: string;
  /** Shown greyed out (the label says why); nothing to run. */
  disabled?: boolean;
  /** Greyed out with nothing to do at all: the label only says what the button is for ("Use", "Throw"). */
  idle?: boolean;
  run?: ActionRun;
}

/** All five buttons, always: one with nothing to do is `disabled` (greyed out), never left out. */
export type ActionPlan = Record<ActionSlot, PlannedAction>;

/** The buttons with nothing to do: what each is for, greyed out. */
const IDLE: ActionPlan = {
  hold: { does: 'hands', label: 'Pick up', disabled: true, idle: true },
  interact: { does: 'place', label: 'Interact', disabled: true, idle: true },
  use: { does: 'tool', label: 'Use', disabled: true, idle: true },
  extra: { does: 'throw', label: 'Throw', disabled: true, idle: true },
  evil: { does: 'mischief', label: 'Mischief', disabled: true, idle: true },
};
const idle = (): ActionPlan => ({ hold: { ...IDLE.hold }, interact: { ...IDLE.interact }, use: { ...IDLE.use }, extra: { ...IDLE.extra }, evil: { ...IDLE.evil } });

const CREATURES = new Set(['human', 'humanoid', 'animal']);
const PEOPLE = new Set(['human', 'humanoid']);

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
    case 'drink':
      return `Give ${thing} a drink from ${item}`;
    default:
      return `${cap(verb.replace(/_/g, ' '))} ${thing} with ${item}`;
  }
}

const flagsOf = (engine: Engine, e: Entity): readonly string[] => engine.props(e)?.flags ?? [];
const has = (engine: Engine, e: Entity, flag: string) => flagsOf(engine, e).includes(flag);

/** Whether a program of the verb binds on these roles with nobody missing (an item it needs is there). */
function runnable(engine: Engine, o: Offer): boolean {
  const p = engine.programs.choose(engine, o.verb, o.roles);
  return !!p && Object.keys(p.roles).every((r) => r in o.roles);
}

/** Whether some program of `verb` binds on exactly these roles. */
const binds = (engine: Engine, verb: string, roles: Record<string, string>): boolean => {
  const p = engine.programs.choose(engine, verb, roles);
  return !!p && Object.keys(p.roles).every((r) => r in roles);
};

/** A button that runs steps as a command of the player's ("i put the cheese in the toaster"). */
const plainSteps = (label: string, list: Step2[], text = label.toLowerCase()): Omit<PlannedAction, 'does'> => ({ label, run: { kind: 'steps', text, steps: list } });
/** The same, of a kind. */
const steps = (does: ActionDoes, label: string, list: Step2[], text?: string): PlannedAction => ({ does, ...plainSteps(label, list, text) });
const call = (verb: string, roles: Record<string, string>): Step2 => ({ op: 'call', verb, roles });

/** Verbs the player does to a thing that get no button: picking up is the hold button's, walking up to a thing or
 *  pushing it is not worth one, getting on is what riding does, and the rest are for what one holds or a dog. */
const NOT_MINE = new Set(['pick_up', 'walk', 'run', 'push', 'mount', 'dismount', 'put_down', 'drop', 'carry', 'fetch', 'throw', 'give', 'roll']);
/** What the player may do to a creature themselves: the rest (switching the blacksmith, opening the dog) is nonsense. */
const MINE_ON_CREATURES = new Set(['ride', 'handshake', 'hug', 'extinguish']);
/** Working a control: one button per thing, whichever of these the offers rank first. */
const CONTROLS = new Set(['switch', 'toggle', 'press', 'operate', 'pull', 'turn']);
/** How a button says a verb the player does to a thing, where its plain words don't ("Sit on chair"). */
const MINE: Record<string, string> = {
  sit: 'sit on',
  lie_down: 'lie on',
  climb: 'climb on',
  stand_on: 'stand on',
  handshake: 'shake hands with',
  drink: 'drink from',
  extinguish: 'put out',
  toggle: 'flip',
  operate: 'work',
};
/** A thing's own verb, said as the player starting it. */
const OWN: Record<string, (t: string) => string> = {
  toast: () => 'Make toast',
  roll: (t) => `Roll ${t}`,
  cook: (t) => `Start ${t}`,
  pet: (t) => `Pet ${t}`,
};

/** What the player reads out of a thing with words on it (paper things); anything else says nothing much. */
const READS: Record<string, string> = {
  'declaration of independence': 'We hold these truths to be self-evident, that all men are created equal...',
  'box of chocolates': 'Life is like a box of chocolates. You never know what you\u2019re gonna get.',
  package: 'FRAGILE. This side up. Handle with care!',
  paper: 'Dear diary, today I was a piece of paper.',
};

const WHY: Record<string, string> = {
  too_heavy: 'Too heavy to lift',
  too_big: 'Too big to carry',
  unreachable: "Can't reach it",
  busy: 'Someone has it',
  state: "Can't pick that up",
  no_slot: "Can't pick that up",
};

interface Cand extends PlannedAction {
  score: number;
}

/** The anchor types a thing is put in by: what sits at one of these is in the thing. */
const INSIDE_TYPES = new Set(['slot', 'inside']);

/** Whether `e` is in its parent: in a slot or the room inside, or at the bottom of an open container. */
function isInside(engine: Engine, e: Entity): Entity | null {
  if (!e.parent || !e.anchor?.startsWith('@')) return null;
  const p = engine.world.get(e.parent);
  if (!p || p.id === PLAYER_BODY) return null;
  const name = e.anchor.slice(1);
  const a = anchorSetOf(p)?.set.list.find((x) => x.name === name);
  if (!a) return null;
  if (INSIDE_TYPES.has(a.type)) return p;
  return a.type === 'base' && has(engine, p, 'container') && !has(engine, p, 'alive') ? p : null;
}

/** Whether a thing has an opening things go in by (slots, the room inside, an open top), so nothing is put "on" it. */
function hasOpening(engine: Engine, e: Entity): boolean {
  const list = anchorSetOf(e)?.set.list ?? [];
  if (list.some((a) => INSIDE_TYPES.has(a.type))) return true;
  return has(engine, e, 'container') && list.some((a) => a.type === 'mouth');
}

/** Whether a thing is a surface to put things on: not alive, nor food, nor with an opening (those take things in),
 *  with a top, and between 25 cm and 1.8 m tall (a table, a bench, a chair, a dresser; not a ball, a hat, a door or
 *  a house); a taller thing with a top (a bookcase) when its top is the very point looked at. */
function isSurface(engine: Engine, e: Entity, at?: Vec3): boolean {
  if (CREATURES.has(e.kind) || has(engine, e, 'alive') || has(engine, e, 'edible') || hasOpening(engine, e)) return false;
  if (!e.structure && !topPoint(e)) return false;
  const h = itemExtents(e)[1];
  if (h >= 0.25 && h <= 1.8) return true;
  // taller (a bookcase): only when its top itself is what they look at
  return !e.structure && h > 1.8 && !!at && at[1] >= engine.world.worldPos(e)[1] + topHeight(e) - 0.08;
}

/** What is in a thing (its slots, the room inside, an open top), sorted by id. */
function contents(engine: Engine, e: Entity): Entity[] {
  return engine.world
    .children(e.id)
    .filter((c) => !c.hidden && !c.local && isInside(engine, c) === e && typeof c.state.piece_of !== 'string')
    .sort((x, y) => (x.id < y.id ? -1 : 1));
}

/** Done in there: toasted, melted, burnt, hot or cold, fried by a microwave (sim/appliances.ts), so taking it out
 *  comes first. */
const DONE_STATES = ['toasted', 'burnt', 'melted', 'hot', 'cold', 'frozen', 'broken', 'charred', 'burst', 'popped', 'puffed'];
const done = (e: Entity) => DONE_STATES.some((k) => e.state[k] === true) || (e.sim?.temp ?? 0) > 50 || (e.sim?.brown ?? 0) > 0.2 || (e.sim?.melt ?? 0) > 0.2;

/** A thing one swings at someone: held in a hand, sharp or with a blade, and at least 30 cm long. */
function isWeapon(engine: Engine, e: Entity): boolean {
  const fig = figureOfEntity(e);
  const blade = !!fig && [...partKinds(fig).values()].some((k) => k.kind === 'blade');
  return has(engine, e, 'holdable') && (has(engine, e, 'sharp') || blade) && Math.max(...itemExtents(e)) >= 0.3;
}

/** The light a thing has (a lamp's bulb, a candle's flame), whether it is on, and whether it is a flame. */
function lightOf(e: Entity): { on: boolean; flame: boolean } | null {
  const s = anchorSetOf(e);
  const a = s?.set.list.find((x) => x.type === 'light');
  if (!s || !a) return null;
  const m = moverOf(e, s.fig, a);
  const kind = s.fig ? partKinds(s.fig).get(m.part)?.kind : undefined;
  return { on: moverOn(e, m), flame: kind === 'flame' };
}

/** Whether a thing has a control a person works (a lever, a button, a knob), or is electric, or has a flame to
 *  light: what makes switching, pressing or turning it sensible (not the blacksmith, the nail or a heap of ash). */
function controllable(engine: Engine, e: Entity): boolean {
  if (e.structure) return true;
  if (has(engine, e, 'electric')) return true;
  const fig = figureOfEntity(e);
  if (!fig) return false;
  const kinds = [...partKinds(fig).values()].map((k) => k.kind);
  if (kinds.some((k) => familyOf(k) === 'control')) return true;
  return kinds.includes('flame') && engine.props(e)?.mat !== 'stone';
}

/** Whether a code-drawn thing has a part of a kind family (a door or a lid: `opener`). */
function hasKind(e: Entity, fam: string): boolean {
  const fig = figureOfEntity(e);
  return !!fig && [...partKinds(fig).values()].some((k) => familyOf(k.kind) === fam);
}

/** The verb a thing's control takes by its kind: a knob is turned, a lever pulled, a button pressed, a switch
 *  flipped; none for a thing with no control part. */
function controlVerb(e: Entity): string | undefined {
  const fig = figureOfEntity(e);
  if (!fig) return undefined;
  const kinds = new Set([...partKinds(fig).values()].map((k) => k.kind));
  return kinds.has('knob') ? 'turn' : kinds.has('lever') ? 'pull' : kinds.has('button') ? 'press' : kinds.has('switch') ? 'toggle' : undefined;
}

/** How a control verb on a thing is said: a light's on or off, else the verb. */
function controlLabel(verb: string, e: Entity, name: string): string {
  const l = lightOf(e);
  if (l && (verb === 'switch' || verb === 'toggle' || verb === 'operate' || verb === 'press')) {
    if (l.flame) return l.on ? `Blow out ${name}` : `Light ${name}`;
    return l.on ? `Turn off ${name}` : `Turn on ${name}`;
  }
  return `${cap(MINE[verb] ?? verb)} ${name}`;
}

/** The nearest person (alive, awake, not the player) within `r` metres of the player, if any. */
function nearestPerson(engine: Engine, r: number, not?: string): Entity | undefined {
  const w = engine.world;
  const p = w.player.pos;
  let best: Entity | undefined;
  let bd = r;
  for (const e of w.entities.values()) {
    if (e.id === not || e.id === PLAYER_BODY || e.local || e.hidden || !PEOPLE.has(e.kind) || isDown(e)) continue;
    if (!has(engine, e, 'alive')) continue;
    const q = w.worldPos(e);
    const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
    if (d < bd || (d === bd && best && e.id < best.id)) {
      bd = d;
      best = e;
    }
  }
  return best;
}

/** A gadget's acts (a phone's call, photo and music, a camcorder's recording), best first: `gadget` is the phone
 *  (held or on the table), `at` what the player looks at (a photo of it). */
function gadgetActs(engine: Engine, gadget: Entity, at: Entity | undefined, base: number, does: ActionDoes = 'tool'): Cand[] {
  const out: Cand[] = [];
  const steps = (label: string, list: Step2[], text?: string) => ({ does, ...plainSteps(label, list, text) });
  const g = gadget.id;
  const records = binds(engine, 'record', { self: g });
  const gName = nameOf(gadget);
  const aName = at ? nameOf(at) : '';
  if (records) {
    const roles: Record<string, string> = at ? { self: g, target: at.id } : { self: g };
    if (binds(engine, 'record', roles)) out.push({ ...steps(at ? `Film ${aName}` : 'Record a video', [call('record', roles)], `i record a video with the ${gName}`), score: base + 0.3 });
  }
  // a camera records; it does not call anyone
  // (someone looked at is called, or with nothing looked at whoever is nearest; a thing looked at is photographed)
  const person = !!at && PEOPLE.has(at.kind) && has(engine, at, 'alive') && !isDown(at);
  if (!records && (!at || person) && binds(engine, 'phone', { self: g })) {
    const who = person ? at : nearestPerson(engine, 15);
    if (who && binds(engine, 'phone', { self: g, target: who.id })) {
      const wName = nameOf(who);
      out.push({
        ...steps(at === who ? `Call ${wName}` : 'Call someone', [
          call('phone', { self: g, target: who.id }),
          { op: 'say', id: 'player', text: "Hi, it's me! Fancy a chat?", dur: 2 },
          { op: 'say', id: who.id, text: 'Oh, hello! I am coming over!', dur: 2 },
          { op: 'move', id: who.id, to: { rel: 'near', of: 'player', dist: 'close' }, style: 'walk' },
        ], `i call the ${wName} on the ${gName}`),
        score: base + 0.25,
      });
    } else out.push({ ...steps('Call someone', [call('phone', { self: g }), { op: 'say', id: 'player', text: "Hi, it's me. Call me back!", dur: 2 }], `i call someone on the ${gName}`), score: base + 0.25 });
  }
  const photo: Record<string, string> = at ? { self: g, target: at.id } : { self: g };
  if (binds(engine, 'photograph', photo)) out.push({ ...steps(at ? `Take a photo of ${aName}` : 'Take a photo', [call('photograph', photo)], `i take a photo with the ${gName}`), score: base + 0.2 });
  if (!at && !records && binds(engine, 'play_music', { self: g })) {
    const who = nearestPerson(engine, 6);
    const roles: Record<string, string> = who && binds(engine, 'play_music', { self: g, target: who.id }) ? { self: g, target: who.id } : { self: g };
    out.push({ ...steps('Play music', [call('play_music', roles)], `i play music on the ${gName}`), score: base + 0.28 });
  }
  return out;
}

/** Riding something (a horse, a car, a skateboard: ride.ts): the button that gets off it, else null. */
export function getOffAction(engine: Engine): PlannedAction | null {
  const m = engine.mount;
  if (!m) return null;
  const name = nameOf(m);
  if (!engine.steerable) return { does: 'place', label: `Get off ${name}`, disabled: true };
  return { does: 'place', label: `Get off ${name}`, run: { kind: 'steps', text: `i get off the ${name}`, steps: [{ op: 'call', verb: 'dismount', roles: { self: 'player', target: m.id } }] } };
}

/** What the player has before them, worked out once for all five buttons. */
interface Looking {
  engine: Engine;
  held: Entity | undefined;
  /** The thing looked at, within reach (not what they hold, their own body or a hidden thing). */
  thing: Entity | undefined;
  /** The world point the crosshair is on, when the client has one. */
  at: Vec3 | undefined;
  /** What the player may do with the thing (offers.ts). */
  offers: Offer[];
}

/** Whether an offer has `e` fill a role that uses it as a tool in the hand (tool.ts). */
const asTool = (o: Offer, e: Entity): boolean => Object.entries(o.roles).some(([role, id]) => id === e.id && TOOL_ROLES.has(role));

/**
 * hold: the hands. Empty: take out what is in the thing looked at (the done one first), else pick the thing up.
 * Full: put what is carried down where they look, on the surface looked at ("Put cup on table") or on whatever is
 * under the point (the floor, a table beside the toaster looked at), or hand it to someone looked at.
 */
function holdAction(l: Looking): PlannedAction {
  const { engine, held, thing, at } = l;
  if (held) {
    const hName = nameOf(held);
    // on top of a surface wider than what is carried (never on a thing with an opening): at the point looked at
    if (thing && isSurface(engine, thing, at) && footprintRadius(thing) >= 1.5 * footprintRadius(held)) {
      return { does: 'hands', label: `Put ${hName} on ${nameOf(thing)}`, run: { kind: 'release', how: 'place', onto: thing.id, ...(at ? { at } : {}) } };
    }
    // handed to someone looked at (the hands again: from the player's into theirs)
    const give = thing && PEOPLE.has(thing.kind) ? l.offers.find((o) => o.ok && o.verb === 'give' && o.roles.item === held.id && runnable(engine, o)) : undefined;
    if (give && thing) return steps('hands', withItem('give', hName, nameOf(thing)), [call('give', give.roles)]);
    // looking at a thing that is no surface (a toaster, a dog, a wall): by it, on what it stands on, on their side
    // of it; looking at nothing or at a building, the point itself
    const by = thing && !thing.structure ? besideToward(engine.world, thing, footprintRadius(held) + 0.05) : undefined;
    return { does: 'hands', label: `Put down ${hName}`, run: { kind: 'release', how: 'place', at: by ?? at ?? lookGround(engine.world, REACH_M) } };
  }
  if (!thing) return { ...IDLE.hold };
  const tName = nameOf(thing);
  if (engine.carriesBody(thing.id)) return { does: 'hands', label: "Can't pick that up: you're on it", disabled: true };
  const pick = l.offers.find((o) => o.verb === 'pick_up');
  const liftable = !!pick?.ok && !thing.structure;
  // what is in it comes out first (the done one first: toasted, melted, hot); emptied, the thing itself is lifted
  const inside = contents(engine, thing);
  const it = inside.find(done) ?? inside[0];
  if (it && queryOffers(engine, 'player', { target: it.id, verbs: ['pick_up'] })[0]?.ok) {
    return { does: 'hands', label: `Take ${nameOf(it)} out of ${tName}`, run: { kind: 'hold', id: it.id } };
  }
  if (liftable) {
    const box = isInside(engine, thing);
    return { does: 'hands', label: box ? `Take ${tName} out of ${nameOf(box)}` : `Pick up ${tName}`, run: { kind: 'hold', id: thing.id } };
  }
  return { does: 'hands', label: pick?.why ? (WHY[pick.why] ?? "Can't pick that up") : "Can't pick that up", disabled: true };
}

/**
 * What the thing looked at does where it stands, best first (interact takes the first, and with empty hands extra
 * the second): someone knocked out is woken, its own verbs (make toast, start the microwave, roll), a thing that
 * works in place working (a magnet too big to carry pulling, a telephone on its table: tool.ts), and what the player
 * does to it themselves (sit, open, one control, ride, shake hands). Never what uses the thing as a tool in the
 * hand (eating it, drinking from it, reading it, swinging it): that is `toolActs`, once it is held.
 */
function placeActs(l: Looking): Cand[] {
  const { engine, thing, offers, held } = l;
  if (!thing) return [];
  const w = engine.world;
  const t = thing.id;
  const tName = nameOf(thing);
  const creature = CREATURES.has(thing.kind);
  const cands: Cand[] = [];
  const add = (score: number, label: string, list: Step2[], text?: string) => cands.push({ ...steps('place', label, list, text), score });
  // someone knocked out comes round (not the dead: dead is dead, death.ts)
  if (creature && thing.state.knocked_out === true && !isDead(thing)) {
    const off = w.list().filter((x) => x.state.piece_of === t);
    add(0.95, `Wake ${tName} up`, [...off.map((x): Step2 => ({ op: 'reattach', id: x.id })), { op: 'set', id: t, state: { knocked_out: false }, dur: 0.5 }, { op: 'say', id: t, text: 'Huh? What happened?', dur: 1.8 }]);
  }
  // the thing's own verbs: what the offers give, and the library's own-verbs a thing does when started
  const inside = contents(engine, thing);
  for (const o of offers) {
    if (!o.ok || o.verb === 'pick_up' || o.roles.self !== t || !runnable(engine, o)) continue;
    // what it does with what the player holds (takes it in, eats it) is a use of the held thing: `toolActs`
    if (held && Object.values(o.roles).includes(held.id)) continue;
    const say = OWN[o.verb];
    add(o.verb === 'roll' ? 0.4 : 0.7, say ? say(tName) : `${cap(tName)}: ${o.verb.replace(/_/g, ' ')}`, [call(o.verb, o.roles)]);
  }
  for (const verb of ['cook', 'pet']) if (binds(engine, verb, { self: t })) add(verb === 'cook' ? (inside.length ? 0.75 : 0.45) : 0.65, OWN[verb](tName), [call(verb, { self: t })]);
  if (worksInPlace(engine, thing)) {
    // a magnet that stands where it is pulls the nearest metal thing to it
    if (has(engine, thing, 'magnet')) {
      const at = w.worldPos(thing);
      const near = w
        .list()
        .filter((x) => x.id !== t && x.parent !== t && !x.hidden && !x.local && has(engine, x, 'magnetic') && binds(engine, 'attract', { self: t, target: x.id }))
        .map((x) => ({ x, d: Math.hypot(...w.worldPos(x).map((v, i) => v - at[i])) }))
        .filter((o) => o.d <= 1.5)
        .sort((a, b) => a.d - b.d || (a.x.id < b.x.id ? -1 : 1))[0];
      if (near) add(0.6, `Pull ${nameOf(near.x)} to ${tName}`, [call('attract', { self: t, target: near.x.id })]);
    }
    // a gadget that stands where it is works there (a telephone with its dial)
    if (!creature) cands.push(...gadgetActs(engine, thing, undefined, 0.3, 'place').filter((c) => c.label !== 'Play music'));
  }
  // what the player does to it themselves: one control (a light on or off), and the rest
  let control = false;
  for (const o of offers) {
    if (!o.ok || NOT_MINE.has(o.verb) || o.roles.self !== 'player' || !Object.values(o.roles).includes(t) || !runnable(engine, o)) continue;
    if (creature && !MINE_ON_CREATURES.has(o.verb)) continue;
    // what uses it as a tool in the hand (eat it, drink from it) waits until it is held (universal rule 18)
    if (asTool(o, thing) && has(engine, thing, 'holdable')) continue;
    if (CONTROLS.has(o.verb)) {
      if (control || !controllable(engine, thing)) continue;
      // one control: the verb its control's kind takes (a knob is turned, a lever pulled), and a light's switch
      // only when there is nothing better to do with it (a fridge's bulb, a car's lights)
      const want = controlVerb(thing);
      const pick = (want && offers.find((x) => x.ok && x.verb === want && x.roles.self === 'player' && runnable(engine, x))) || o;
      if (offers.some((x) => x.roles.self === t && x.verb !== 'pick_up' && x.verb !== 'insert') || binds(engine, 'cook', { self: t }) || (!want && (pick.verb === 'operate' || has(engine, thing, 'openable')) && !(lightOf(thing) && !has(engine, thing, 'openable')))) continue;
      control = true;
      add(0.5, controlLabel(pick.verb, thing, tName), [call(pick.verb, pick.roles)]);
      continue;
    }
    // a door, a lid or a drawer opens; a bucket's handle does not
    if ((o.verb === 'open' || o.verb === 'close') && !thing.structure && !hasKind(thing, 'opener')) continue;
    const words = MINE[o.verb] ?? o.verb.replace(/_/g, ' ');
    add((o.verb === 'ride' ? 0.8 : o.verb === 'extinguish' ? 0.99 : 0.55) + o.utility * 0.1, `${cap(words)} ${tName}`, [call(o.verb, o.roles)], `i ${words} the ${tName}`);
  }
  return cands;
}

/**
 * What is held, used (the use button takes the best): on the thing looked at (put it in, feed it, light it, pour it
 * on, hit with it, pull with a magnet, put a hat on, photograph), and by itself (a gadget's own acts, pour it
 * out, swing a weapon, eat it, drink from it, read it). The free swing of whatever is held (universal rule 20) is
 * the default here when nothing more specific applies.
 */
function toolActs(l: Looking): Cand[] {
  const { engine, held, thing, offers } = l;
  if (!held) return [];
  const cands: Cand[] = [];
  const hName = nameOf(held);
  const h = held.id;
  if (thing) {
    const t = thing.id;
    const tName = nameOf(thing);
    const creature = CREATURES.has(thing.kind);
    const alive = has(engine, thing, 'alive');
    // what the thing takes it in: put it in, feed it
    const best = offers.find((o) => o.ok && o.roles.self === t && o.roles.item === h && runnable(engine, o));
    if (best) cands.push({ ...steps('tool', withItem(best.verb, hName, tName), [call(best.verb, best.roles)]), score: best.verb === 'insert' ? 0.9 : 0.85 });
    const ins = offers.find((o) => o.verb === 'insert' && o.roles.self === t);
    if (!best && ins && !ins.ok && (ins.why === 'too_big' || ins.why === 'no_slot')) cands.push({ does: 'tool', label: ins.why === 'no_slot' ? `${cap(tName)} is full` : `${cap(hName)} won't fit in ${tName}`, disabled: true, score: 0.2 });
    // fire and water by hand: light it with a held flame, fill a vessel at water, pour it on the thing
    cands.push(...fireWater(engine, held, thing));
    // a weapon at a creature: hit it (cartoon: knocked out, or a head pops off)
    if (creature && alive && !isDown(thing) && isWeapon(engine, held) && binds(engine, 'strike', { self: 'player', target: t, tool: h })) {
      const after: Step2[] = has(engine, held, 'sharp')
        ? [{ op: 'if', cond: { all: [{ chance: 0.5 }, { has: t, kind: 'head' }] }, then: [{ op: 'detach', id: t, part: `${t}%head` }], else: [{ op: 'set', id: t, state: { knocked_out: true }, dur: 0.6 }] }]
        : [{ op: 'set', id: t, state: { knocked_out: true }, dur: 0.6 }];
      cands.push({ ...steps('tool', `Hit ${tName} with ${hName}`, [call('strike', { self: 'player', target: t, tool: h }), ...after]), score: 0.88 });
    }
    // anything at anything: smack it (the weapon's own swing above comes first)
    const hit = !cands.some((c) => c.label === `Hit ${tName} with ${hName}`) && hitAction(engine, held, thing);
    if (hit) cands.push(hit);
    // a magnet at a metal thing: it flies to the magnet and sticks
    if (has(engine, held, 'magnet') && thing.parent !== h && binds(engine, 'attract', { self: h, target: t })) cands.push({ ...steps('tool', `Use ${hName} on ${tName}`, [call('attract', { self: h, target: t })]), score: 0.86 });
    // a hat on someone's head
    if (has(engine, held, 'wearable') && PEOPLE.has(thing.kind) && anchorSetOf(thing)?.set.list.some((a) => a.type === 'head')) {
      cands.push({ ...steps('tool', `Put ${hName} on ${tName}`, [{ op: 'move', id: h, to: { anchor: `${t}@top` }, style: 'arc' }, { op: 'attach', id: h, to: t, where: `${t}@top` }, { op: 'say', id: t, text: 'Ooh, thank you!', dur: 1.5 }]), score: 0.75 });
    }
    // a gadget at the thing: photograph it, film it, call the one looked at (what a gadget is for comes before
    // giving it away or hitting with it)
    cands.push(...gadgetActs(engine, held, thing, PEOPLE.has(thing.kind) ? 0.62 : 0.25));
  } else {
    cands.push(...gadgetActs(engine, held, undefined, 0.5));
    cands.push(...fireWater(engine, held, undefined));
    if (isWeapon(engine, held) && binds(engine, 'whirl', { self: 'player', item: h })) cands.push({ ...steps('tool', `Swing ${hName} round`, [call('whirl', { self: 'player', item: h })]), score: 0.35 });
  }
  // by itself, whatever is looked at: eat it, what the player does with it in the hand (drink from it), read it
  if (has(engine, held, 'edible')) cands.push({ does: 'tool', label: `Eat ${hName}`, run: { kind: 'release', how: 'eat' }, score: 0.4 });
  for (const o of queryOffers(engine, 'player', { target: h })) {
    if (!o.ok || NOT_MINE.has(o.verb) || o.verb === 'eat' || o.roles.self !== 'player' || !asTool(o, held) || !runnable(engine, o)) continue;
    const words = MINE[o.verb] ?? o.verb.replace(/_/g, ' ');
    cands.push({ ...steps('tool', `${cap(words)} ${hName}`, [call(o.verb, o.roles)], `i ${words} the ${hName}`), score: 0.38 });
  }
  if (engine.props(held)?.mat === 'paper') cands.push(readAction(engine, held));
  return cands;
}

/** Words on what is held (paper things): held up before the eyes and read out, the head following the lines; one
 *  in no state to be read (soggy, burnt: sim/appliances.ts) is only tried. */
function readAction(engine: Engine, held: Entity): Cand {
  const hName = nameOf(held);
  const unread = outOfOrder(held, engine.props(held), 'read');
  if (unread) return { ...steps('tool', `Try to read ${hName}`, fizzleSteps(held.id, unread, 'player')), score: 0.39 };
  const text = READS[held.word] ?? 'Hmm... nothing much to read.';
  return {
    ...steps('tool', `Read ${hName}`, [
      {
        op: 'par',
        do: [
          { op: 'reach', id: 'player', limb: 'handR', to: 'player@mouth', off: [0, 0, { v: 0.2, u: 'h', of: 'player' }], hold: 3 },
          { op: 'anim', id: 'player', name: 'read' },
          { op: 'say', id: 'player', text, dur: 3.5 },
        ],
      },
    ]),
    score: 0.39,
  };
}

/** A thing in no state to do it (a broken phone, a frozen drink: sim/appliances.ts) is only tried: the button says
 *  so, and pressing it shows it fail. */
function tried(engine: Engine, cands: Cand[]): Cand[] {
  const w = engine.world;
  for (const c of cands) {
    const st = c.run?.kind === 'steps' ? c.run.steps.find((x) => x.op === 'call') : undefined;
    if (!st || st.op !== 'call') continue;
    for (const id of Object.values(st.roles)) {
      const x = typeof id === 'string' ? w.get(id) : undefined;
      const o = x ? outOfOrder(x, engine.props(x), st.verb) : null;
      if (!x || !o) continue;
      c.label = `Try to ${c.label.charAt(0).toLowerCase()}${c.label.slice(1)}`;
      c.run = { kind: 'steps', text: c.label.toLowerCase(), steps: fizzleSteps(x.id, o, 'player') };
      break;
    }
  }
  return cands;
}

/** Best first (stable: ties keep the order they were listed in); one label once; those that can be pressed before
 *  those that only say why not. */
function ranked(cands: Cand[]): PlannedAction[] {
  const seen = new Set<string>();
  const list = cands
    .map((c, i) => ({ c, i }))
    .sort((a, b) => Number(!!a.c.disabled) - Number(!!b.c.disabled) || b.c.score - a.c.score || a.i - b.i)
    .map((x) => x.c)
    .filter((c) => !seen.has(c.label) && (seen.add(c.label), true));
  return list.map(({ score: _s, ...a }): PlannedAction => a);
}

/**
 * The five buttons for the player looking at `target` (an entity id, or none), at the world point `at` where the
 * crosshair meets it, when the client has one: what is put down, thrown, poured or put in goes to that point, and
 * it picks out someone's behind for the evil button. Every slot is always there (greyed out with nothing to do), and
 * carries only its own kind of action (`SLOT_DOES`).
 */
export function planActions(engine: Engine, target?: string | null, at?: Vec3 | null): ActionPlan {
  const plan = idle();
  // riding, the pad steers and the one button gets off (what the ride does where it is)
  const off = getOffAction(engine);
  if (off) return { ...plan, interact: off };
  const w = engine.world;
  const held = w.player.held ? w.get(w.player.held) : undefined;
  let thing = target ? w.get(target) : undefined;
  if (thing && (thing.id === held?.id || thing.hidden || thing.local || thing.id === PLAYER_BODY)) thing = undefined;
  const point: Vec3 | undefined = thing && at ? [at[0], at[1], at[2]] : undefined;
  // out of reach: its own act (a click works from anywhere), and what works from afar (a throw at the point, a
  // photo, a call; a creature is called over); walk closer for the rest
  if (thing) {
    const q = w.worldPos(thing);
    if (Math.hypot(q[0] - w.player.pos[0], q[2] - w.player.pos[2]) > REACH_M + footprintRadius(thing)) {
      const far = planActions(engine, null);
      far.interact = { does: 'place', label: `Interact: ${nameOf(thing)}`, run: { kind: 'poke', id: thing.id } };
      if (!held) far.hold = { does: 'hands', label: 'Too far away', disabled: true };
      // a creature can be called over from anywhere
      if (!held && CREATURES.has(thing.kind) && has(engine, thing, 'alive')) far.extra = callOver(thing);
      if (held) {
        if (point && far.extra.run?.kind === 'release') far.extra = { ...far.extra, run: { ...far.extra.run, at: point } };
        const afar = ranked(tried(engine, gadgetActs(engine, held, thing, 0.5))).find((c) => !c.disabled);
        if (afar?.run?.kind === 'steps') far.use = { ...afar, run: { ...afar.run, at: thing.id } };
      }
      return far;
    }
  }
  const l: Looking = { engine, held, thing, at: point, offers: thing ? queryOffers(engine, 'player', { target: thing.id }) : [] };

  // hold: the hands
  plan.hold = holdAction(l);

  // interact: what the thing does where it stands (else its click act); extra, with empty hands, its second
  const inPlace = ranked(tried(engine, placeActs(l))).filter((c) => !c.disabled);
  if (thing) plan.interact = inPlace[0] ?? { does: 'place', label: `Interact: ${nameOf(thing)}`, run: { kind: 'poke', id: thing.id } };

  // use: what is held, on the thing or by itself. Where the player looks is where it lands (what is poured, spilt
  // or dropped in: aim.ts)
  const tools = ranked(tried(engine, toolActs(l)));
  const aim = held ? (point ?? (thing ? undefined : lookGround(w, REACH_M))) : undefined;
  if (tools[0]) plan.use = aim && tools[0].run?.kind === 'steps' ? { ...tools[0], run: { ...tools[0].run, aim } } : tools[0];
  // (nothing more specific to do with it: this is where the free swing of whatever is held belongs, universal
  // rule 20; until then the button says what it is for, greyed out)
  else if (held) plan.use = { does: 'tool', label: `Use ${nameOf(held)}`, disabled: true, idle: true };

  // extra: throw what is held (at the thing, to the point looked at on it; else the way they look); with empty
  // hands, the thing's second act where it stands (a creature is called over)
  if (held) {
    const throwAt = thing ? throwAtAction(engine, held, thing, point) : null;
    plan.extra = throwAt ?? { does: 'throw', label: `Throw ${nameOf(held)}`, run: { kind: 'release', how: 'throw', ...(point ? { at: point } : {}) } };
  } else if (thing && CREATURES.has(thing.kind) && has(engine, thing, 'alive')) plan.extra = callOver(thing);
  else if (inPlace[1]) plan.extra = inPlace[1];

  // evil: the mean-but-funny one (program/mischief.ts), on a button of its own
  const evil = mischiefFor(engine, held, thing, at);
  if (evil) plan.evil = { does: 'mischief', label: evil.label, run: { kind: 'steps', text: evil.text, steps: evil.steps } };
  // someone who holds a grudge against the player (or is scared of them) will not shake hands or hug on a button's
  // say-so (mind/memory.ts): they refuse, and turn away; told to in words, they grumble and do it (subscript.ts)
  if (thing) for (const [slot, a] of Object.entries(plan)) if (slot !== 'evil' && a?.run?.kind === 'steps') a.run = { ...a.run, steps: refuseSocial(engine, thing, a.run.steps) };
  // the player's arm gestures at the thing when the steps do not have them do it themselves
  if (thing) for (const a of Object.values(plan)) if (a?.run?.kind === 'steps' && !namesPlayer(a.run.steps)) a.run = { ...a.run, at: thing.id };
  return plan;
}

/** A button's steps on someone who holds a grudge against the player: a two-person act they will not do is a
 *  refusal instead (a line, a glare, a turn of the back), remembered; anything else as it was. */
function refuseSocial(engine: Engine, thing: Entity, list: Step2[]): Step2[] {
  const social = list.some(
    (s) =>
      (s.op === 'call' && SOCIAL_VERBS.has(s.verb) && Object.entries(s.roles).some(([r, id]) => r !== 'self' && id === thing.id)) ||
      // called over (the button is that one move)
      (list.length === 1 && s.op === 'move' && s.id === thing.id && !!s.to && 'of' in s.to && s.to.of === 'player' && s.to.rel === 'near'),
  );
  if (!social || !remembers(thing)) return list;
  const f = engine.memory.feelingAbout(thing.id, 'player');
  if (!f.grudge && !f.scared) return list;
  const t = thing.id;
  const person = PEOPLE.has(thing.kind);
  const lines = f.scared ? ['Stay AWAY from me!', 'Don\u2019t touch me!'] : ['Hmph. Not after what you did.', 'Ha! As if.', 'Not a chance.'];
  // the first time the plain answer, then the others in turn
  const n = engine.memory.memoryOf(t).find((x) => x.kind === 'refused' && x.did && x.who === 'player')?.n ?? 0;
  const text = person ? lines[n % lines.length] : f.scared ? 'Eeek!' : 'Grrr...';
  return [
    { op: 'par', do: [{ op: 'set', id: t, face: 'player', expression: f.scared ? 'scared' : 'angry', state: { felt: 'refused', felt_by: 'player', felt_did: true } }, { op: 'say', id: t, text, dur: 2 }, { op: 'anim', id: t, name: person ? 'shake_head' : 'shake' }] },
    // and turn their back, a step away
    { op: 'move', id: t, to: { rel: 'away', of: 'player', dist: 'close' }, speed: 'slow', style: 'walk' },
  ];
}

/** How far from the player (to its near edge, along the ground) a thing can be and still have a held flame put to
 *  it: an arm's length and a lean. */
export const ARM_M = 0.58;

/** The player's ground distance to a thing's near edge. */
function edgeDist(engine: Engine, e: Entity): number {
  const w = engine.world;
  const q = w.worldPos(e);
  const r = e.structure ? (Math.min(e.structure.bounds.w, e.structure.bounds.d) / 2) * e.scale : footprintRadius(e);
  return Math.max(0, Math.hypot(q[0] - w.player.pos[0], q[2] - w.player.pos[2]) - r);
}

/** Whether a held flame could set a thing alight: it burns (or is a building) and is not burning or burnt, or it is a
 *  flame that is out (a candle lit from a candle). */
function catches(engine: Engine, e: Entity): boolean {
  if (e.state.on_fire === true || e.state.burnt_out === true || e.state.burnt === true || e.state.spent === true) return false;
  const p = engine.props(e) as Props | null;
  if (isFlameSource(p)) return !flameLit(e, p);
  return has(engine, e, 'flammable') && !has(engine, e, 'alive');
}

/**
 * Fire and water with what is held (universal rules 13 and 14): a lit flame held near something that burns lights
 * it (the `ignite` verb brings the flame to it and the kernel's heat does the rest); a liquid container is filled at
 * water (looked at, or within reach), poured on what is looked at (a fire goes out), poured out on the ground when
 * looking at nothing, and from empty it says so ("It's empty", a tip with nothing coming out).
 */
function fireWater(engine: Engine, held: Entity, thing: Entity | undefined): Cand[] {
  const out: Cand[] = [];
  const h = held.id;
  const hName = nameOf(held);
  const hp = engine.props(held) as Props | null;
  if (thing && isFlameSource(hp) && flameLit(held, hp) && catches(engine, thing)) {
    const tName = nameOf(thing);
    if (edgeDist(engine, thing) <= ARM_M) out.push({ ...steps('tool', `Light ${tName}`, [call('ignite', { self: 'player', target: thing.id, tool: h })], `i light the ${tName} with the ${hName}`), score: 0.93 });
    else out.push({ does: 'tool', label: `Get closer to light ${tName}`, disabled: true, score: 0.3 });
  }
  if (!isLiquidContainer(engine, held)) return out;
  const full = fillOf(held) > 0;
  const fillAt = (src: Entity, score: number): Cand => ({ ...steps('tool', `Fill ${hName} at ${nameOf(src)}`, [call('fill', { self: 'player', item: h, source: src.id })], `i fill the ${hName} at the ${nameOf(src)}`), score });
  if (thing && isWaterSource(engine, thing)) {
    if (!full) out.push(fillAt(thing, 0.96));
    return out;
  }
  if (full) {
    if (thing) {
      const tName = nameOf(thing);
      const fire = thing.state.on_fire === true || (isFlameSource(engine.props(thing) as Props | null) && flameLit(thing, engine.props(thing) as Props | null));
      out.push({ ...steps('tool', `Pour water on ${tName}`, [call('pour', { self: 'player', item: h, target: thing.id })], `i pour the ${hName} on the ${tName}`), score: fire ? 0.99 : 0.8 });
    } else out.push({ ...steps('tool', `Pour out ${hName}`, [call('pour', { self: 'player', item: h })], `i pour out the ${hName}`), score: 0.45 });
    return out;
  }
  const src = nearestWater(engine, { pos: engine.world.player.pos }, REACH_M);
  if (src) out.push(fillAt(src, thing ? 0.85 : 0.6));
  // empty: it is tipped, and nothing comes out
  out.push({
    ...steps('tool', `It's empty`, [
      { op: 'reach', id: 'player', limb: 'handR', to: 'player@chest', off: [0, { v: 0.3, u: 'reach', of: 'player' }, { v: 0.7, u: 'reach', of: 'player' }], dur: 0.3 },
      { op: 'pose', id: 'player', part: 'player@hand:r', rot: [-80, 0, 0], dur: 0.35 },
      { op: 'say', id: 'player', text: `The ${hName} is empty!`, dur: 1.4 },
      { op: 'pose', id: 'player', part: 'player@hand:r', rot: [0, 0, 0], dur: 0.3 },
      { op: 'reach', id: 'player', limb: 'handR', back: true },
    ], `i tip the empty ${hName}`),
    score: src ? 0.4 : 0.84,
  });
  return out;
}

/** "Call the dog over": it walks up to the player. */
function callOver(thing: Entity): PlannedAction {
  const tName = nameOf(thing);
  return { does: 'place', label: `Call ${tName} over`, run: { kind: 'steps', text: `${tName} comes here`, steps: [{ op: 'move', id: thing.id, to: { rel: 'near', of: 'player', dist: 'close' }, style: 'walk' }] } };
}

/** Whether steps name the player anywhere (so the engine gives them a body to do them in). */
const namesPlayer = (steps: Step2[]): boolean => JSON.stringify(steps).includes('"player');

/** What things hard enough to hurt are made of. */
const HARD = new Set(['metal', 'steel', 'iron', 'stone', 'wood', 'ceramic', 'glass', 'bone', 'brick', 'concrete']);
/** What things that break when they hit something are made of (besides the `breakable` flag). */
const BRITTLE = new Set(['glass', 'ceramic', 'porcelain']);

/**
 * "Hit X with Y" for whatever is held, at whatever is looked at: the library's swing (`strike`, from where the player
 * stands: their arm swings at it), then what the blow does by what the held thing is: someone hit with something
 * hard and heavy is knocked out, else says ouch; a thing is bumped, or knocked over when it is small and the blow is
 * heavy; a breakable held thing breaks. Null when the swing does not bind (a structure, a thing with no place).
 */
function hitAction(engine: Engine, held: Entity, thing: Entity): Cand | null {
  const h = held.id;
  const t = thing.id;
  if (thing.structure || thing.parent === h || !binds(engine, 'strike', { self: 'player', target: t, tool: h })) return null;
  const after = blowSteps(engine, held, thing);
  if (!after) return null;
  return { ...steps('tool', `Hit ${nameOf(thing)} with ${nameOf(held)}`, [call('strike', { self: 'player', target: t, tool: h }), ...after]), score: isCreature(engine, thing) ? 0.42 : 0.35 };
}

/** "Throw X at Y": it flies from where the player stands in an arc to the thing, to the point looked at on it
 *  (engine `release('throw', onto, at)`), and once it gets there the blow lands as a hit's would; then it falls by
 *  the thing. */
function throwAtAction(engine: Engine, held: Entity, thing: Entity, at?: Vec3): PlannedAction | null {
  if (thing.structure || thing.parent === held.id) return null;
  const after = blowSteps(engine, held, thing, 'thrown_at');
  if (!after) return null;
  return { does: 'throw', label: `Throw ${nameOf(held)} at ${nameOf(thing)}`, run: { kind: 'release', how: 'throw', onto: thing.id, ...(at ? { at } : {}), then: after } };
}

const isCreature = (engine: Engine, e: Entity) => CREATURES.has(e.kind) && has(engine, e, 'alive');

/** What a blow from a held thing does to a thing (a hit, or the thing thrown at it), by the held thing's mass and
 *  what it is made of: someone hit with something hard and heavy is knocked out, else says ouch; a thing is bumped,
 *  or knocked over when it is small and the blow heavy; a breakable held thing breaks. Null for someone already
 *  knocked out. */
function blowSteps(engine: Engine, held: Entity, thing: Entity, felt?: string): Step2[] | null {
  const h = held.id;
  const t = thing.id;
  const hp = engine.props(held);
  const mass = hp?.mass ?? (held.massClass === 'heavy' ? 20 : held.massClass === 'light' ? 0.5 : 2);
  const hard = HARD.has(hp?.mat ?? '') && !has(engine, held, 'soft');
  const after: Step2[] = [];
  if (isCreature(engine, thing)) {
    if (thing.state.knocked_out === true) return null;
    // a dead body is only bumped
    if (isDead(thing)) return [{ op: 'anim', id: t, name: 'shake', times: 1 }];
    const person = PEOPLE.has(thing.kind);
    // they remember who threw what at them (mind/memory.ts)
    if (felt) after.push({ op: 'set', id: t, state: { felt, felt_by: 'player', felt_with: h } });
    if (hard && mass >= 1.5) after.push({ op: 'set', id: t, state: { knocked_out: true }, dur: 0.6 });
    else after.push({ op: 'par', do: [{ op: 'anim', id: t, name: 'shake', times: 1 }, { op: 'say', id: t, text: person ? (hard ? 'Ow! Hey!' : 'Ouch!') : 'Yelp!', dur: 1.4 }] });
  } else {
    const small = itemExtents(thing)[1] < 1.2 && thing.massClass !== 'heavy';
    after.push({ op: 'anim', id: t, name: small && mass >= 1 ? 'fall_over' : 'wobble', times: 1 });
  }
  if (has(engine, held, 'breakable') || BRITTLE.has(hp?.mat ?? '')) after.push({ op: 'effect', name: 'dust', id: h, dur: 0.8 }, { op: 'remove', id: h, how: 'explode' });
  return after;
}

/** Do a planned action on the engine. `before` runs first for anything that changes the world (an undo point). */
export function runAction(engine: Engine, run: ActionRun, before?: () => void): void {
  if (run.kind === 'poke') {
    engine.poke(run.id);
    return;
  }
  before?.();
  if (run.kind === 'hold') engine.hold(run.id);
  else if (run.kind === 'release') {
    const at = run.how === 'throw' && run.onto ? engine.world.get(run.onto) : undefined;
    const p = engine.world.player.pos;
    const q = at ? engine.world.worldPos(at) : null;
    if (!engine.release(run.how, run.onto, run.at) || !at || !q) return;
    // the arm follows through at it, and once it gets there the blow lands
    engine.gesture(at.id);
    if (run.then?.length) {
      const s = engine.open(undefined, undefined, { actor: 'player', verb: 'throw' });
      engine.append(s, { op: 'wait', dur: throwSeconds(Math.hypot(q[0] - p[0], q[2] - p[2])) });
      for (const st of run.then) engine.append(s, st);
      engine.seal(s);
    }
  }
  else if (run.kind === 'eat') {
    if (engine.hold(run.id)) engine.release('eat');
  } else {
    const s = engine.open(undefined, run.text, { actor: 'player', verb: 'command' }, 2, run.aim);
    for (const st of run.steps) engine.append(s, st);
    engine.seal(s);
    // what does it is not the player: their arm gestures at it from where they stand
    if (run.at) engine.gesture(run.at);
  }
}
