/**
 * Idle life: what a living thing does when nothing is urgent, LocalMind's "nothing urgent" branch (shared/mind):
 * now and then it turns, wanders a few steps round its home, or fidgets. Turns and wanders prefer orientations the
 * player can see. Anything a command touched is left alone for a while so "the dog sits" does not get wandered away
 * from. Shared things get it from their minds (the MindSystem asks each in turn, in id order, each drawing from its
 * own random stream); one client's own things (traffic's people) get it here, after them, with their own limit, so
 * they never change what happens to shared ones.
 */
import type { Entity, Vec3 } from '../types';
import type { Engine } from './index';
import { footprints, findFreeSpot } from './place';
import { footprintRadius } from './sizing';
import { faceViewer, visibleYaw, wrapDeg } from './facing';
import { isSolidFigure } from './transform';
import { PLAYER_BODY } from './body';
import { isDown } from './death';

const SCRIPTED_COOLDOWN_S = 12;
const WANDER_RADIUS_M = 3;
/** Idle starts per mind step for shared things, and per logic step for local ones. */
const MAX_PER_TICK = 4;

export class Idle {
  private readonly next = new Map<string, number>();
  private readonly home = new Map<string, Vec3>();
  readonly lastScripted = new Map<string, number>();
  enabled = true;
  /** Only things this lets through get idle life (the town: the people walking about). */
  filter: ((e: Entity) => boolean) | null = null;

  constructor(private readonly engine: Engine) {}

  living(e: Entity): boolean {
    // one knocked out, dead, asleep or frozen stays where it lies; one the player rides goes where they steer it
    const down = isDown(e) || e.state.asleep === true || e.state.frozen === true;
    return (e.kind === 'animal' || e.kind === 'human' || e.kind === 'humanoid') && !down && !e.hidden && !e.parent && this.engine.world.onGround(e) && this.engine.world.get(PLAYER_BODY)?.parent !== e.id;
  }

  /** Starts so far this mind step (shared things). */
  private started = 0;

  /** A mind step begins: the shared things' limit starts again. */
  beginTick(): void {
    this.started = 0;
  }

  /** One client's own living things (traffic's people), which have no minds: idle life, each logic step. */
  tickLocal(): void {
    if (!this.enabled) return;
    const local: Entity[] = [];
    for (const e of this.engine.world.entities.values()) if (e.local && this.living(e) && (!this.filter || this.filter(e))) local.push(e);
    local.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let started = 0;
    for (const e of local) if (started < MAX_PER_TICK && this.step(e)) started++;
    for (const id of [...this.next.keys()]) if (!this.engine.world.has(id)) this.forget(id);
  }

  /** A shared thing's mind has nothing urgent: idle life when it is due (`home`: where it wanders round). */
  life(e: Entity, home?: Vec3): boolean {
    if (!this.enabled || this.started >= MAX_PER_TICK || !this.living(e)) return false;
    if (home && !this.home.has(e.id)) this.home.set(e.id, [...home]);
    if (!this.step(e)) return false;
    this.started++;
    return true;
  }

  /** Idle life for one thing if it is due: true when it started something. */
  private step(e: Entity): boolean {
    const engine = this.engine;
    const now = engine.time;
    if (!this.home.has(e.id)) this.home.set(e.id, [...e.pos]);
    const due = this.next.get(e.id);
    if (due !== undefined && now < due) return false;
    const rng = engine.rngFor('idle', e.id);
    if (due === undefined) {
      this.next.set(e.id, now + 2 + rng() * 6);
      return false;
    }
    this.next.set(e.id, now + 4 + rng() * 8);
    if (engine.scheduler.isClaimed(e.id, 'xz') || engine.scheduler.isClaimed(e.id, 'y') || engine.scheduler.isClaimed(e.id, 'facing')) return false;
    if (now - (this.lastScripted.get(e.id) ?? -1e9) < SCRIPTED_COOLDOWN_S) return false;
    // an actor busy with a goal of its own is left to it (agenda.ts)
    if (engine.agenda.running(e.id)) return false;
    const roll = rng();
    // things placed on display (the gallery) keep their pose and only fidget
    if (e.state.stay && !e.state.wander) this.fidget(e, rng);
    else if (roll < 0.4) this.turn(e, rng);
    else if (roll < 0.75) this.wander(e, rng);
    else this.fidget(e, rng);
    return true;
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
