/**
 * LocalMind (design §5): the placeholder mind. Its reflexes, most urgent first:
 *
 *   flee    fire within 6 m (a thing on fire, or burning), or a thing flying at it within 4 m: it runs away, scared
 *           (a person cries out); skipped by the brave (bravery ≥ 0.7) unless it is very close
 *   eat     hungry (≥ 0.75), food within 5 m nobody holds: `call eat` (the verb walks over and picks it up)
 *   sit     tired (≥ 0.8), a free seat within 6 m: `call sit` (getting off what it rides first, the planner's)
 *   stand   seated, rested (< 0.3) and bored (≥ 0.6): `call stand_up`
 *   greet   wanting company (≥ 0.7), a person within 4 m (an NPC or the player): turns to them, waves, says hello;
 *           animals wag or nod
 *   look    curious (≥ 0.6) at something new (spawned in the last 20 s), moving, burning or busy within 10 m, or
 *           bored (≥ 0.8) and looking about: turns to it and looks; past 3 m it walks over first (`call walk`)
 *   home    on display and away from home: walks back
 *   idle    nothing urgent: life as before (a turn, a short wander round home, a fidget; engine/idle.ts)
 *
 * A thing on display (state.stay, the demo world's people) is tethered: it only goes for what is within TETHER_M of
 * its home (food on its table, the stool beside it, something to look at close by), turns and waves at whoever
 * comes by, and walks back home when nothing else is going on; it runs off only to flee.
 *
 * Every decision draws only from the mind's own seeded stream and reads the world in id order, so replays decide
 * the same.
 */
import { ablaze } from '../sim/flame';
import { entityProps } from '../props/figureProps';
import type { Engine } from '../engine/index';
import type { Step2 } from '../program/schema';
import type { Entity, Vec3 } from '../types';
import { PERCEPT_M, type Intent, type Mind, type MindSelf } from './types';
import type { Feeling } from './memory';
import { PLAYER_BODY } from '../engine/body';
import { isDown } from '../engine/death';

const FIRE_M = 6;
const FLY_M = 4;
const FOOD_M = 5;
const SEAT_M = 6;
const GREET_M = 4;
const LOOK_WALK_M = 3;
/** A tethered mind's reach: what it may eat, sit on or walk to, measured from its home. */
const TETHER_M = 3;
/** Further than this from home, a tethered mind with nothing to do walks back. */
const HOME_M = 0.6;
const NEW_S = 20;

const PEOPLE = new Set(['human', 'humanoid']);
const LIVING = new Set(['human', 'humanoid', 'animal']);

const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const person = (e: Entity) => PEOPLE.has(e.kind);

function flags(engine: Engine, e: Entity): readonly string[] {
  return engine.props(e)?.flags ?? [];
}

function burning(e: Entity): boolean {
  return ablaze(e, entityProps(e));
}

/** The nearest of `list` to `self`, ties by id (the list is in id order). */
function nearest(at: Vec3, list: Entity[]): Entity | undefined {
  let best: Entity | undefined;
  let bd = Infinity;
  for (const x of list) {
    const d = flat(x.pos, at);
    if (d < bd - 1e-9) {
      best = x;
      bd = d;
    }
  }
  return best;
}

/** Seconds of the world's clock between snubs of the same mind, paybacks, warm greetings. */
const SNUB_S = 20;
const PAYBACK_S = 120;
const WARM_S = 40;
/** How close someone it fears sends it running; how close one it holds a grudge against gets a glare and a turned
 *  back (or, rarely, paid back); how close a pal gets a warm hello. */
const FEAR_M = 7;
const SNUB_M = 4;
const PAYBACK_M = 6;
const WARM_M = 5;

/**
 * What it remembers shows (memory.ts): it runs from someone who frightened it (set it on fire, knocked it out) when
 * they come near; glares at, and turns its back on, someone it holds a grudge against, and rarely gets them back
 * (walks up and flicks them on the head: cartoon); greets a pal warmly, and may tag along. The nearest of each
 * kind; fading as the memories do.
 */
function remembered(engine: Engine, me: MindSelf, felt: ReadonlyMap<string, Feeling>, people: boolean): Intent | null {
  const self = me.e;
  const now = engine.world.clock;
  const placed: Array<{ who: string; d: number; f: Feeling }> = [];
  for (const [who, f] of felt) {
    if (!f.scared && !f.grudge && !f.fond) continue;
    let at: Vec3 | undefined;
    if (who === 'player') at = engine.world.player.pos;
    else {
      const x = me.near.find((n) => n.id === who);
      if (x && !isDown(x)) at = x.pos;
    }
    if (at) placed.push({ who, d: flat(at, me.pos), f });
  }
  if (!placed.length) return null;
  placed.sort((a, b) => a.d - b.d || (a.who < b.who ? -1 : 1));
  const say = (lines: readonly string[]) => lines[Math.floor(me.rng() * lines.length) % lines.length];
  const scary = placed.find((x) => x.f.scared && x.d < FEAR_M);
  if (scary) {
    const steps: Step2[] = [
      { op: 'par', do: [...(people ? [{ op: 'set' as const, id: self.id, face: scary.who, expression: 'scared' as const }, { op: 'say' as const, id: self.id, text: say(['Stay away from me!', 'Not YOU again!', 'Keep back!']), dur: 1.4 }] : [{ op: 'say' as const, id: self.id, text: 'Eeek!', dur: 1.2 }]), { op: 'anim', id: self.id, name: 'scared' }] },
      { op: 'move', id: self.id, to: { rel: 'away', of: scary.who, dist: 'far' }, speed: 'run' },
    ];
    // (not urgent enough to cut short a fright already running, or to act within a command's hands-off)
    return { goal: 'flee', steps, urgency: 0.75, target: scary.who, serves: { scared: 0.3 } };
  }
  const sore = placed.find((x) => x.f.grudge && x.d < PAYBACK_M);
  if (sore && people && sore.f.attitude < -0.5 && now - (me.marks.payback ?? -1e9) > PAYBACK_S && me.rng() < 0.12) {
    const w = sore.who;
    const steps: Step2[] = [
      { op: 'par', do: [{ op: 'set', id: self.id, face: w, expression: 'angry' }, { op: 'say', id: self.id, text: say(['This is for earlier!', 'Payback time!', 'Remember me?']), dur: 1.6 }] },
      { op: 'move', id: self.id, to: { rel: 'near', of: w, dist: 'close' }, speed: 'run', style: 'walk' },
      { op: 'par', do: [{ op: 'reach', id: self.id, limb: 'handR', to: `${w}@head`, alt: [w], dur: 0.18, hold: 0.2 }, { op: 'say', id: w, text: 'Ow! Hey!', dur: 1.2, delay: 0.2 }, { op: 'anim', id: w, name: 'shake', delay: 0.2 }] },
      { op: 'reach', id: self.id, limb: 'handR', back: true, dur: 0.25 },
      { op: 'par', do: [{ op: 'set', id: self.id, expression: 'happy', state: { felt: 'payback', felt_by: w, felt_did: true } }, { op: 'say', id: self.id, text: 'Ha! Now we’re even.', dur: 1.8 }, { op: 'anim', id: self.id, name: 'laugh' }] },
    ];
    return { goal: 'payback', steps, urgency: 0.5, target: w, mark: 'payback', serves: { bored: 0.1 } };
  }
  if (sore && sore.d < SNUB_M && now - (me.marks.snub ?? -1e9) > SNUB_S) {
    const w = sore.who;
    const steps: Step2[] = people
      ? [
          { op: 'par', do: [{ op: 'set', id: self.id, face: w, expression: 'angry' }, { op: 'say', id: self.id, text: say(['Hmph.', 'Oh. It’s YOU.', 'I haven’t forgotten.', 'Don’t even look at me.']), dur: 1.8 }, { op: 'anim', id: self.id, name: 'shake_head' }] },
          { op: 'move', id: self.id, to: { rel: 'away', of: w, dist: 'close' }, speed: 'slow', style: 'walk' },
          { op: 'wait', dur: 2 },
          { op: 'set', id: self.id, expression: 'neutral' },
        ]
      : [{ op: 'par', do: [{ op: 'set', id: self.id, face: w, expression: 'angry' }, { op: 'say', id: self.id, text: 'Grrr...', dur: 1.4 }] }, { op: 'move', id: self.id, to: { rel: 'away', of: w, dist: 'close' }, speed: 'slow' }];
    return { goal: 'snub', steps, urgency: 0.45, target: w, mark: 'snub', serves: { social: me.needs.social } };
  }
  const pal = placed.find((x) => x.f.fond && x.d < WARM_M);
  if (pal && now - (me.marks.warm ?? -1e9) > WARM_S) {
    const w = pal.who;
    const steps: Step2[] = people
      ? [{ op: 'set', id: self.id, face: w, expression: 'happy' }, { op: 'par', do: [{ op: 'call', verb: 'wave', roles: { self: self.id } }, { op: 'say', id: self.id, text: say(['Hey, pal!', 'Good to see you!', 'There you are!']), dur: 1.6 }] }]
      : [{ op: 'set', id: self.id, face: w, expression: 'happy' }, { op: 'anim', id: self.id, name: flags(engine, self).includes('alive') && me.rng() < 0.5 ? 'wag' : 'hop' }];
    // and may tag along a little
    if (!me.tethered && pal.d > 1.5 && me.rng() < 0.4) steps.push({ op: 'move', id: self.id, to: { rel: 'near', of: w, dist: 'near' }, speed: 'walk', style: 'walk' });
    return { goal: 'warm', steps, urgency: 0.4, target: w, mark: 'warm', serves: { social: 0, bored: 0.3 } };
  }
  return null;
}

export class LocalMind implements Mind {
  readonly name = 'local';

  reflex(engine: Engine, me: MindSelf): Intent | null {
    const self = me.e;
    const n = me.needs;
    const t = me.traits;
    const people = person(self);
    /** Whether a thing is within `m` of it (and, tethered, within reach of home). */
    const within = (x: Entity, m: number) => flat(x.pos, me.pos) < m && (!me.tethered || flat(x.pos, me.home) < TETHER_M);

    // flee: fire, or a thing flying at it
    let danger: Entity | undefined;
    let dd = Infinity;
    for (const x of me.near) {
      const d = flat(x.pos, me.pos);
      const hot = burning(x) && d < FIRE_M;
      const flying = me.fast.has(x.id) && d < FLY_M && !LIVING.has(x.kind);
      if ((hot || flying) && d < dd) {
        danger = x;
        dd = d;
      }
    }
    if (danger && (t.bravery < 0.7 || dd < 2)) {
      const fire = burning(danger);
      const steps: Step2[] = [
        { op: 'par', do: [...(people ? [{ op: 'set' as const, id: self.id, expression: 'scared' as const }, { op: 'say' as const, id: self.id, text: fire ? 'Fire!' : 'Whoa!', dur: 1.2 }] : []), { op: 'anim', id: self.id, name: 'scared' }] },
        { op: 'move', id: self.id, to: { rel: 'away', of: danger.id }, speed: 'run' },
      ];
      return { goal: 'flee', steps, urgency: 1, target: danger.id, serves: { scared: 0.2, bored: 0 } };
    }

    // what it remembers of those near (memory.ts): fled from, got back, turned from, greeted warmly
    const felt = engine.memory.feelings(self.id);
    if (felt.size) {
      const it = remembered(engine, me, felt, people);
      if (it) return it;
    }

    // stand up, rested and bored of sitting (anything else that needs its feet, the planner stands it up for)
    if (me.seated && n.tired < 0.3 && n.bored >= 0.6) return { goal: 'stand', steps: [{ op: 'call', verb: 'stand_up', roles: { self: self.id } }], urgency: 0.4, serves: { bored: 0.2 } };

    // eat: hungry, food nearby nobody holds
    if (n.hunger >= 0.75) {
      const food = nearest(
        me.pos,
        me.near.filter((x) => within(x, FOOD_M) && flags(engine, x).includes('edible') && !LIVING.has(x.kind) && !x.hidden),
      );
      if (food) return { goal: 'eat', steps: [{ op: 'call', verb: 'eat', roles: { self: self.id, item: food.id } }], urgency: 0.6, target: food.id, serves: { hunger: 0.05, bored: 0.2 } };
    }

    // sit: tired, a free seat nearby (people only: a dog lies where it is)
    if (people && !me.seated && n.tired >= 0.8) {
      const seat = nearest(
        me.pos,
        me.near.filter((x) => within(x, SEAT_M) && flags(engine, x).includes('sittable') && !engine.world.children(x.id).some((c) => LIVING.has(c.kind) || c.id === PLAYER_BODY)),
      );
      if (seat) return { goal: 'sit', steps: [{ op: 'call', verb: 'sit', roles: { self: self.id, target: seat.id } }], urgency: 0.5, target: seat.id, serves: { tired: 0.1, bored: 0.3 } };
    }

    // greet: wanting company, someone nearby (the player too)
    if (n.social >= 0.7) {
      const p = engine.world.player.pos;
      // never someone it holds a grudge against
      const sore = (id: string) => felt.get(id)?.grudge === true || felt.get(id)?.scared === true;
      const others = me.near.filter((x) => person(x) && x.id !== PLAYER_BODY && !isDown(x) && flat(x.pos, me.pos) < GREET_M && !sore(x.id));
      const who = nearest(me.pos, others);
      const playerNear = flat(p, me.pos) < GREET_M && !engine.world.has(PLAYER_BODY) && !sore('player');
      const to = playerNear && (!who || flat(p, me.pos) < flat(who.pos, me.pos)) ? 'player' : who?.id;
      if (to) {
        const lines = ['Hello!', 'Hi there!', 'Nice day.', 'Oh, hello.'];
        const steps: Step2[] = people
          ? [{ op: 'set', id: self.id, face: to, expression: 'happy' }, { op: 'par', do: [{ op: 'call', verb: 'wave', roles: { self: self.id } }, { op: 'say', id: self.id, text: lines[Math.floor(me.rng() * lines.length) % lines.length], dur: 1.6 }] }]
          : [{ op: 'set', id: self.id, face: to }, { op: 'anim', id: self.id, name: flags(engine, self).includes('alive') && me.rng() < 0.5 ? 'wag' : 'nod' }];
        return { goal: 'greet', steps, urgency: 0.35, target: to, serves: { social: 0, bored: 0.3 } };
      }
    }

    // look: something new, moving or going on catches its eye; or, bored, it looks about at what is near
    const bored = n.bored >= 0.8;
    if (n.curious >= 0.6 || bored) {
      const now = engine.time;
      const odd = (x: Entity) => me.fast.has(x.id) || (x.createdAt > 0 && now - x.createdAt >= 0 && now - x.createdAt < NEW_S) || burning(x) || me.busy.has(x.id);
      const seen = me.near.filter((x) => x.id !== PLAYER_BODY && !x.local && !x.structure && flat(x.pos, me.pos) > 0.5);
      let it = nearest(me.pos, seen.filter(odd));
      // bored: any thing near, its pick drawn from its stream
      if (!it && bored && seen.length) it = seen[Math.floor(me.rng() * seen.length) % seen.length];
      if (it) {
        const d = flat(it.pos, me.pos);
        const walk = d > LOOK_WALK_M && within(it, PERCEPT_M);
        const look: Step2[] = [{ op: 'set', id: self.id, face: it.id }, { op: 'anim', id: self.id, name: people ? (me.rng() < 0.5 ? 'think' : 'look') : 'look_around' }];
        const steps: Step2[] = walk ? [{ op: 'call', verb: 'walk', roles: { self: self.id, target: it.id } }, ...look] : look;
        return { goal: walk ? 'go' : 'look', steps, urgency: 0.3, target: it.id, serves: { curious: 0, bored: 0.3 } };
      }
    }

    // home: one on display wanders back to its place when nothing else is going on
    if (me.tethered && !me.seated && flat(me.pos, me.home) > HOME_M) {
      return { goal: 'home', steps: [], to: [...me.home], urgency: 0.2 };
    }

    return { goal: 'idle', steps: [], urgency: 0 };
  }
}
