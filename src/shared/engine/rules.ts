import { contained } from '../sim/reactions';
import type { Props } from '../props/schema';
import type { Entity } from '../types';
import type { ResolvedStep } from '../schema';
import type { Bump } from './collide';
import type { Engine, EngineEvent } from './index';
import type { Cause } from './codes';

const BUMP_COOLDOWN_S = 0.8;
const MAX_REACTIONS_PER_FRAME = 8;
const PERSON_LINES = ['hey!', 'oops', 'watch it', 'excuse me', 'careful!', 'oh!'];
const ANIMAL_LINES = ['!', '?!', '!!'];

/**
 * Reactive behaviour: what happens when the player bumps things, and a few state rules (fire, water, landing).
 * Reactions never steal an entity that a script is currently moving; they wobble it instead.
 */
export class Rules {
  private readonly until = new Map<string, number>();

  constructor(private readonly engine: Engine) {
    engine.on((ev) => this.onEvent(ev));
  }

  private cool(key: string, seconds: number): boolean {
    const now = this.engine.time;
    if ((this.until.get(key) ?? -1) > now) return false;
    this.until.set(key, now + seconds);
    return true;
  }

  /** A reaction's script: a bump's is the bumped thing's own, one to an event carries on that event's cause. */
  private run(steps: ResolvedStep[], cause?: Cause): void {
    this.engine.run(steps, `rule_${this.engine.nextKey()}`, cause);
  }

  /** Called once per frame with the player's contacts. */
  bumps(bumps: Bump[]): void {
    let n = 0;
    for (const b of bumps) {
      if (n >= MAX_REACTIONS_PER_FRAME) break;
      const e = this.engine.world.get(b.id);
      if (!e || !this.cool(`bump:${b.id}`, BUMP_COOLDOWN_S)) continue;
      n++;
      this.react(e, b);
    }
  }

  private react(e: Entity, b: Bump): void {
    this.engine.withCause({ actor: e.id, verb: 'bump' }, () => this.reactNow(e, b));
  }

  private reactNow(e: Entity, b: Bump): void {
    const moving = this.engine.scheduler.isClaimed(e.id, 'xz');
    const rng = this.engine.rngFor('bump', e.id);
    const pick = (arr: string[]) => arr[Math.floor(rng() * arr.length)];
    switch (e.massClass) {
      case 'animal':
        if (moving) this.run([{ op: 'anim', id: e.id, name: 'wobble' }]);
        else
          this.run([
            { op: 'par', do: [{ op: 'move', id: e.id, to: { rel: 'away', of: 'player', dist: 'close', height: 'ground' }, speed: 'run', style: 'hop' }, { op: 'say', id: e.id, text: pick(ANIMAL_LINES), dur: 1 }] },
          ]);
        break;
      case 'person':
        if (moving) this.run([{ op: 'anim', id: e.id, name: 'wobble' }]);
        else {
          this.run([
            { op: 'par', do: [{ op: 'move', id: e.id, to: { rel: rng() < 0.5 ? 'left' : 'right', of: 'player', dist: 'close', height: 'ground' }, speed: 'walk', style: 'walk' }, { op: 'say', id: e.id, text: pick(PERSON_LINES), dur: 1.5 }] },
          ]);
        }
        break;
      case 'light':
        if (!moving) {
          // nudge away from the player, then wobble
          e.pos[0] += -b.nx * 0.4;
          e.pos[2] += -b.nz * 0.4;
        }
        this.run([{ op: 'anim', id: e.id, name: 'wobble' }]);
        break;
      case 'medium':
        this.run([{ op: 'anim', id: e.id, name: 'wobble' }]);
        break;
      case 'heavy':
      default: {
        // the thing stands firm; whatever sits on it rattles
        const kids = this.engine.world.children(e.id).slice(0, 4);
        if (kids.length) this.run([{ op: 'par', do: kids.map((k) => ({ op: 'anim' as const, id: k.id, name: 'wobble' as const })) }]);
        break;
      }
    }
  }

  private onEvent(ev: EngineEvent): void {
    // what a reaction does carries the cause of the event it reacts to
    this.engine.withCause(ev.cause, () => this.onEventNow(ev));
  }

  private onEventNow(ev: EngineEvent): void {
    const w = this.engine.world;
    if (ev.type === 'stateChange' && ev.key === 'on_fire') {
      // a burning thing shows fire and smoke; put out, steam, unless it burnt through. Water and heat themselves
      // are the kernel's (sim/kernel.ts)
      const e = w.get(ev.id);
      if (!e) return;
      if (ev.value === true) {
        // a candle or lantern in its holder burns clean: a flame, no smoke, until it spills
        const names = contained(e, this.engine.props(e) as Props | null) ? ['fire'] : ['fire', 'smoke'];
        for (const name of names) if (!e.effects.includes(name)) e.effects.push(name);
      } else if (ev.value === false) {
        e.effects = e.effects.filter((n) => n !== 'fire' && n !== 'smoke');
        // put out with water, it steams (the kernel's douse plays it); burnt through or spent, it does not
      }
      return;
    }
    if (ev.type === 'stateChange' && ev.key === 'spilled' && ev.value === true) {
      const e = w.get(ev.id);
      if (e && e.state.on_fire === true && !e.effects.includes('smoke')) e.effects.push('smoke');
      return;
    }
    if (ev.type === 'land') {
      const e = w.get(ev.id);
      if (e && this.cool(`land:${e.id}`, 0.5)) this.engine.emit({ type: 'effect', key: `dust:${e.id}:${this.engine.nextKey()}`, name: 'dust', id: e.id, dur: 0.6 });
    }
  }
}
