/**
 * Hand tools and things that work where they stand (universal rule 18): an action that uses a thing as a tool is
 * offered only while that thing is held; looking at it offers picking it up and what it does where it stands.
 *
 * Which is which is read off the thing, never off a list of words:
 *
 *  - a thing WORKS IN PLACE when it cannot be carried (a car, a fountain, a refrigerator), is alive or a figure of
 *    someone (a dog is set on someone from where it stands; a doll stares), is ridden (a scooter honks), or has a
 *    control of its own that a hand works where it stands (a lever, a button, a knob, a switch, a crank: a toaster
 *    fires its toast, a lever is pulled);
 *  - everything else that can be carried is a HAND TOOL: what is done with it (blown, spat, shone, poured, swung,
 *    read, eaten, drunk from, called on) needs it in the hand.
 *
 * A verb uses a thing as a tool when the thing fills the verb's `item` or `tool` role (`TOOL_ROLES`): the player
 * eats, drinks from, throws, gives, swings or strikes with what they hold, while they sit on, open, switch or ride
 * a `target` where it stands.
 */
import type { Entity } from '../types';
import type { Engine } from './index';
import { figureOfEntity } from './transform';
import { familyOf, partKinds } from '../figure/kinds';

const SOMEONE = new Set(['human', 'humanoid', 'animal']);

/** The roles of a verb that a thing fills as a tool in the hand. */
export const TOOL_ROLES: ReadonlySet<string> = new Set(['item', 'tool']);

/** Whether a thing has a control part a hand works where it stands (a lever, a button, a knob, a switch). */
function hasControl(e: Entity): boolean {
  if (e.structure) return true;
  const fig = figureOfEntity(e);
  return !!fig && [...partKinds(fig).values()].some((k) => familyOf(k.kind) === 'control');
}

/** Whether a thing does what it does where it stands (see the header). */
export function worksInPlace(engine: Engine, e: Entity): boolean {
  const flags = engine.props(e)?.flags ?? [];
  if (!flags.includes('holdable')) return true;
  if (flags.includes('alive') || SOMEONE.has(e.kind)) return true;
  if (flags.includes('rideable')) return true;
  return hasControl(e);
}

/** Whether what is done with a thing needs it in the hand (see the header). */
export function isHandTool(engine: Engine, e: Entity): boolean {
  return !worksInPlace(engine, e);
}
