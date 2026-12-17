/**
 * Idle life: living things that nobody is scripting occasionally turn, wander a few steps around where they
 * stand, or fidget. Turns and wanders prefer orientations the player can see. Anything a command touched is left
 * alone for a while so "the dog sits" does not get wandered away from. Shared things go in id order, each drawing
 * from its own random stream; one client's own things (traffic's people) take their turn after them, with their
 * own limit, so they never change what happens to shared ones.
 */
import type { Entity, Vec3 } from '../types';
import type { Engine } from './index';
import { footprints, findFreeSpot } from './place';
import { footprintRadius } from './sizing';
import { faceViewer, visibleYaw, wrapDeg } from './facing';
import { isSolidFigure } from './transform';
import { PLAYER_BODY } from './body';

const SCRIPTED_COOLDOWN_S = 12;
const WANDER_RADIUS_M = 3;
const MAX_PER_TICK = 2;

export class Idle {
  private readonly next = new Map<string, number>();
  private readonly home = new Map<string, Vec3>();
  readonly lastScripted = new Map<string, number>();
  enabled = true;
  /** Only things this lets through get idle life (the town: the people walking about). */
  filter: ((e: Entity) => boolean) | null = null;

  constructor(private readonly engine: Engine) {}

  private living(e: Entity): boolean {
    // one knocked out, asleep or frozen stays where it lies; one the player rides goes where they steer it
    const down = e.state.knocked_out === true || e.state.asleep === true || e.state.frozen === true;
    return (e.kind === 'animal' || e.kind === 'human' || e.kind === 'humanoid') && !down && !e.hidden && !e.parent && this.engine.world.onGround(e) && this.engine.world.get(PLAYER_BODY)?.parent !== e.id;
  }

  tick(): void {
    if (!this.enabled) return;
    const shared: Entity[] = [];
    const local: Entity[] = [];
    for (const e of this.engine.world.entities.values()) {
      if (!this.living(e) || (this.filter && !this.filter(e))) continue;
      (e.local ? local : shared).push(e);
    }
    shared.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.pass(shared);
    this.pass(local);
    for (const id of [...this.next.keys()]) if (!this.engine.world.has(id)) this.forget(id);
  }

  private pass(list: Entity[]): void {
    const engine = this.engine;
    const now = engine.time;
    let started = 0;
    for (const e of list) {
      if (!this.home.has(e.id)) this.home.set(e.id, [...e.pos]);
      const due = this.next.get(e.id);
      if (due !== undefined && (now < due || started >= MAX_PER_TICK)) continue;
      const rng = engine.rngFor('idle', e.id);
      if (due === undefined) {
        this.next.set(e.id, now + 2 + rng() * 6);
        continue;
      }
      this.next.set(e.id, now + 4 + rng() * 8);
      if (engine.scheduler.isClaimed(e.id, 'xz') || engine.scheduler.isClaimed(e.id, 'y') || engine.scheduler.isClaimed(e.id, 'facing')) continue;
      if (now - (this.lastScripted.get(e.id) ?? -1e9) < SCRIPTED_COOLDOWN_S) continue;
      // an actor busy with a goal of its own is left to it (agenda.ts)
      if (engine.agenda.running(e.id)) continue;
      started++;
      const roll = rng();
      // things placed on display (the gallery) keep their pose and only fidget
      if (e.state.stay && !e.state.wander) this.fidget(e, rng);
      else if (roll < 0.4) this.turn(e, rng);
      else if (roll < 0.75) this.wander(e, rng);
      else this.fidget(e, rng);
    }
  }

  forget(id: string): void {
    this.next.delete(id);
    this.home.delete(id);
    this.lastScripted.delete(id);
  }

  private turn(e: Entity, rng: () => number): void {
    const engine = this.engine;
    const sign = rng() < 0.5 ? -1 : 1;
    const want = wrapDeg((e.yaw ?? 0) + sign * (60 + rng() * 90));
    // a solid model just turns; a flat cutout keeps its face to the viewer so it never stands edge-on
    if (isSolidFigure(e)) return engine.turn(e.id, want, e.flip, e.kind === 'animal' ? 'hop' : undefined, `idle_${engine.nextKey()}`);
    const yaw = faceViewer(visibleYaw(want, e.pos, engine.world.player.pos, 0.75), e.pos, engine.world.player.pos);
    const flip = rng() < 0.5;
    engine.turn(e.id, yaw, flip, e.kind === 'animal' ? 'hop' : undefined, `idle_${engine.nextKey()}`);
  }

  private wander(e: Entity, rng: () => number): void {
    const engine = this.engine;
    const home = this.home.get(e.id) ?? e.pos;
    const a = rng() * Math.PI * 2;
    const r = 0.8 + rng() * (WANDER_RADIUS_M - 0.8);
    let tx = home[0] + Math.cos(a) * r;
    let tz = home[2] + Math.sin(a) * r;
    const lim = engine.world.radius - 3;
    const dist = Math.hypot(tx, tz);
    if (dist > lim) {
      tx *= lim / dist;
      tz *= lim / dist;
    }
    // on dry land only, at the ground's height there
    const spot = findFreeSpot(footprints(engine.world, new Set([e.id]), e.local), tx, tz, footprintRadius(e), rng, engine.world.player, 3, engine.world);
    if (Math.hypot(spot[0] - home[0], spot[2] - home[2]) > WANDER_RADIUS_M + 1.5) return;
    if (Math.hypot(spot[0] - e.pos[0], spot[2] - e.pos[2]) < 0.4) return;
    const style = e.kind === 'animal' ? (rng() < 0.5 ? 'hop' : 'walk') : 'walk';
    engine.run([{ op: 'move', id: e.id, to: { rel: 'near', of: 'player', height: 'ground' }, speed: 'slow', style, dest: [spot[0], spot[1], spot[2]] }], `idle_${engine.nextKey()}`);
  }

  private fidget(e: Entity, rng: () => number): void {
    const engine = this.engine;
    const name = e.kind === 'animal' ? (rng() < 0.6 ? 'hop' : 'wobble') : rng() < 0.5 ? 'nod' : 'bounce';
    engine.run([{ op: 'anim', id: e.id, name, times: 1 }], `idle_${engine.nextKey()}`);
  }
}
