import type { Entity, TimeOfDay, Vec3, World } from '../types';
import { MAX_PAR, StepSchema, clampsIn, type Action, type ResolvedAction, type ResolvedBuild, type ResolvedSpawn, type ResolvedStep, type Step, type WordResolution } from '../schema';
import { figureOfEntity, isSolidFigure } from './transform';
import { getFigure } from '../figure/items';
import { findPart, pieceFigure, restFacing } from '../figure/pose';
import { reactionFor } from '../figure/anim';
import type { FigPart, Figure } from '../figure/types';
import { anchorsOf, v1AnchorName } from '../figure/anchors';
import { kindOf } from '../figure/kinds';
import { entityProps } from '../props/figureProps';
import { resolveFigureWord, unitLabel } from '../props/units';
import { apply as applyM, solve as solveFigure } from '../figure/math';
import { hash32, makeRng } from './math';
import type { CommandLog, LogInput } from './log';
import { footprintRadius, massClassFor, renderHeight } from './sizing';
import { findPiece, type Rig } from '../rig';
import { DEG, rotateY } from './math';
import { resolvePlace, supportAt } from './place';
import { clampReach, spotOnTop } from './aim';
import { Scheduler, type Script, type Task } from './scheduler';
import { FallTask, GRAVITY, makeTasks, type EmitRecord } from './tasks';
import { Occupancy } from './occupancy';
import { ProgramLibrary, bindProgram, type BoundProgram } from '../program/bind';
import { LIBRARY } from '../program/library';
import type { Program, Step2 } from '../program/schema';
import { MAX_ID, eachStep, madeRefs, streamedRoles, type StepResolutions } from '../program/streamed';
import { pointOf, type Target, type ThingProps } from '../program/rel';
import { runReach, type ReachArgs, type ReachTask } from './ik';
import { WorldModel } from './world';
import { turnWheels } from './wheels';
import { Rules } from './rules';
import { Kernel } from '../sim/kernel';
import { Idle } from './idle';
import { isDead } from './death';
import { Agenda } from './agenda';
import { MindSystem } from '../mind/system';
import { Memory } from '../mind/memory';
import { Containment } from './contain';
import { yawFacing } from './facing';
import { YawTask } from './tasks';
import { CallTask } from './subscript';
import { stopOver } from './budget';
import { resolvePlayerCollisions, resolvePlayerVsStructures, type Bump } from './collide';
import { structureRadius } from '../structure/collide';
import { seatOnTerrain, structureEntity, yawToward } from '../structure/entity';
import { isPropGen } from '../structure/index';
import { Parts, round } from '../structure/build';
import { findMovers, findPieceName, moverState, movers, pieceParts, wantedState, type Mover } from '../structure/joints';
import type { Structure } from '../structure/types';
import type { Cause, WarnCode } from './codes';
import { BODY_WORD, PLAYER_BODY, REACH_M, TRAVEL_VERBS, bodyEntity, bodyRefs, bodyYawFor, castPlayer, gestureSteps, isPersonWord, type BodySpec } from './body';
import { handsOf } from './hands';
import { SWING_CHAIN_S, SWING_COOLDOWN_S, planSwing, startSweep, swingable } from './swing';
import { mountOf, rideStep, type RideState, type SteerInput } from './ride';
import { eatAfter, fizzleSteps, outOfOrder } from '../sim/appliances';

/** What an event says, before the engine stamps it with its cause. */
export type EngineEventBody =
  | { type: 'spawn'; id: string }
  | { type: 'remove'; id: string; how?: string }
  | { type: 'morph'; id: string; word: string }
  | { type: 'attach'; id: string; to: string }
  | { type: 'say'; id?: string; text: string; dur: number }
  | { type: 'effect'; key: string; name: string; id?: string; pos?: Vec3; dur?: number; loop?: boolean }
  | { type: 'effectStop'; key: string }
  | { type: 'land'; id: string; on?: string; height: number }
  | { type: 'arrive'; id: string; target?: string }
  | { type: 'stateChange'; id: string; key: string; value: boolean | number | string }
  | { type: 'scriptDone'; id: string }
  | { type: 'sky'; time: string }
  /** A click or tap. `clip` is the reaction a code-drawn figure plays (none when it runs its own act). */
  | { type: 'poke'; id: string; part?: string; clip?: string }
  /** A part of a code-drawn thing starts moving to a new pose. */
  | { type: 'pose'; id: string; part: string }
  /** A whole-body move or gesture starting (for its sound). `follows`: the clip stands in for a hand kept on this
   *  thing while it moves (a reach with `follow`, reach.ts). */
  | { type: 'anim'; id: string; name: string; times: number; follows?: string }
  /** A reach with the arms (IK) starting: `to` is what it reaches for (an entity or anchor reference), none for a
   *  point. For traces and sounds; the renderer reads the pose itself. */
  | { type: 'reach'; id: string; hand: string; to?: string }
  /** Something could not be done as written: a coded warning (codes.ts). */
  | { type: 'warn'; code: WarnCode; msg: string }
  /** A verb's precondition could not be made to hold (engine/plan.ts): who, what, with what, and what they said.
   *  The client may ask the model for a repair (client/app/repair.ts). */
  | { type: 'planFail'; cmd: string; actor: string; verb: string; roles: Record<string, string>; reason: string }
  /** A mind decided to do something (shared/mind): who, what, and what about. */
  | { type: 'mind'; id: string; goal: string; target?: string };

/** Every event carries its cause: the command, entity and verb that led to it (§2.4). */
export type EngineEvent = EngineEventBody & { cause: Cause };

/** Seconds per logic step: the engine thinks 30 times a second, whatever the frame rate. */
export const STEP_S = 1 / 30;
/** How the player lets go of what they carry: put it down in front of them, put it on a thing (`place`, with the
 *  thing's id), throw it, or eat it. A program that takes it (puts it in the toaster, a dog that eats it) takes it
 *  out of their hands by itself. */
export type ReleaseHow = 'drop' | 'throw' | 'eat' | 'place';
/** How the player takes their body back from a command: fighting it off, or getting up from where it sits. */
export type FreeHow = 'struggle' | 'stand';
/** Where a carried thing rides: held up before the eyes (this high above the feet), this far out, a little below
 *  where the player looks (radians), so in first person it shows low in the middle of the view between the hands
 *  (drawn over the world) rather than behind them; the angle stays between `lo` and `hi`. */
const CARRY = { eye: 1.45, out: 0.6, below: 0.17, lo: -1.1, hi: 0.25 };
/** How far off a looked-at point can be for a throw to be aimed at it (further, it is thrown the way they look). */
export const THROW_AIM_M = 12;
/** Seconds a thing the player throws at something `d` metres off flies before it gets there. */
export function throwSeconds(d: number): number {
  return Math.min(0.8, Math.max(0.3, d / 9));
}
/** Seconds what the player picks up takes to glide into their hands. */
const HOLD_GLIDE_S = 0.3;
/** The longest a v2 command runs (§3.9). */
export const MAX_COMMAND_S = 60;
export { MAX_ID };

/**
 * Headless simulation: world model + scheduler + events. No rendering, no DOM; the client renders `world` every
 * frame and the server can run it for tests.
 */
export class Engine {
  readonly world: WorldModel;
  readonly scheduler: Scheduler;
  readonly rules: Rules;
  /** Heat, water and cold (design §2.3): 10 Hz, every third logic step. */
  readonly kernel: Kernel;
  readonly idle: Idle;
  /** What living things decide to do by themselves (shared/mind): below commands and goals, above idle life. */
  readonly minds: MindSystem;
  /** What living things remember of what happens to them and around them, and how they feel about who did it. */
  readonly memory: Memory;
  /** Living things shut in boxes (contain.ts: universal rule 24). */
  readonly contain: Containment;
  /** Actors' lasting goals, and the world's clock (agenda.ts). */
  readonly agenda: Agenda;
  time = 0;
  /** Run logic in fixed 1/30 s steps, however long frames are (`advance`): the server, the validation harness and
   *  tests do; while off, `update(dt)` runs one step of the frame's own length (the client, until the end of 1c). */
  fixedStep = false;
  /** Logic steps run so far. */
  tick = 0;
  /** How far real time has got into the next fixed step (0..1): what drawing interpolates by. */
  alpha = 0;
  /** Where inputs are recorded (see `startLog`); null records nothing. */
  log: CommandLog | null = null;
  private acc = 0;
  private listeners: Array<(e: EngineEvent) => void> = [];
  private keySeq = 0;
  private idSeq = 0;
  /** Scripts opened from outside (typed commands, hand-written scripts) whose streams have not ended. */
  private readonly inputs = new Map<string, Script>();
  private inputSeq = 0;
  /** The player as last logged. */
  private loggedPlayer: { pos: Vec3; yaw: number; pitch: number } | null = null;
  private readonly pokeUntil = new Map<string, number>();
  /** Ids an act has promised to things it will spawn or take off (so two copies of it never share one). */
  private readonly reserved = new Set<string>();
  /** Each thing's running act script. */
  private readonly actScripts = new Map<string, string>();
  /** How a drawing comes apart, when its rig is loaded (the client supplies it; pieces need it). */
  rigs: (file: string) => Rig | undefined = () => undefined;
  /** What a word spawned by an act looks like and how big it is. By default from its code-drawn figure; the
   *  server can supply the vocabulary's. */
  resolveWord: (word: string) => WordResolution | null = (word) => resolveFromFigure(word);
  /** Who is in or on which anchor: attachments and running `use` steps' reservations (§1.8). */
  readonly occupancy: Occupancy;
  /** A thing's props (flags, material, unit) for program needs and conditions (§2.1): its figure's merged props, or
   *  a structure's from its parts (props/figureProps.ts). */
  props: (e: Entity) => ThingProps | null = (e) => entityProps(e);
  /** The verbs `call` reaches and offers are made of (the verb library, §3.6): the shared verbs every engine
   *  starts with (program/library.ts), and any added later. */
  readonly programs = new ProgramLibrary(LIBRARY);
  /** Timed emitters `emit` steps registered, for the 1d kernel (no heat is simulated here). */
  readonly emitters: EmitRecord[] = [];
  /** The person the player's body is (body.ts): the client sets the avatar's. */
  bodySpec: BodySpec = { word: BODY_WORD, heightM: 1.75 };
  /** The commands driving the player's body: while one runs, the body is theirs. */
  private readonly hijacks = new Set<string>();
  /** The commands that took the player's body somewhere (a walk of their own, getting off a seat): while one runs,
   *  the player goes where it goes; else it stays where they stand (body.ts). */
  private readonly travels = new Set<string>();
  /** What the player just took into their hands glides there from where it was (from, and when it set off). */
  private heldGlide: { id: string; from: Vec3; t0: number } | null = null;
  /** What the player's pad says to what they ride (ride.ts), as last logged, and the ride it steers. */
  private steering: SteerInput = { throttle: 0, turn: 0 };
  private rideState: RideState | null = null;

  constructor(world: World) {
    this.world = new WorldModel(world);
    this.occupancy = new Occupancy(this.world);
    this.scheduler = new Scheduler((action, script) => {
      // remember what commands touched so idle life leaves it alone for a while (a v2 step names roles: its self)
      if (!script.id.startsWith('idle_') && !script.id.startsWith('rule_') && !script.id.startsWith('mind_')) {
        let target: string | undefined;
        if (script.lang === 1) target = (action as { id?: string }).id;
        else if (script.root.streamed && script.callDepth === 0) {
          // a typed command's step names its things by id, or by a name it bound; a call, by its self
          const st = action as Step2;
          const ref = st.op === 'call' ? st.roles.self : (action as { id?: string }).id;
          const b = ref ? script.lookup(ref) : undefined;
          target = b?.k === 'ent' ? b.ids[0] : ref;
        } else {
          const self = script.lookup('self');
          target = self?.k === 'ent' ? self.ids[0] : undefined;
        }
        if (target) {
          // the first living thing a command sets doing something is its lead (says why if a budget stops it)
          if (!script.root.lead) {
            const t = this.world.get(target);
            if (t && (t.kind === 'human' || t.kind === 'humanoid' || t.kind === 'animal')) script.root.lead = target;
          }
          this.idle.lastScripted.set(target, this.time);
          let set = this.involved.get(target);
          if (!set) this.involved.set(target, (set = new Set()));
          set.add(script.root.id);
        }
      }
      // the player's body does things from where it stands: a walk up to something is not walked (body.ts)
      if (script.lang === 2 && (action as Step2).op === 'move' && this.bodyStays(action as Extract<Step2, { op: 'move' }>, script)) return [];
      return makeTasks(action, script, this);
    });
    this.rules = new Rules(this);
    this.kernel = new Kernel(this);
    this.idle = new Idle(this);
    this.agenda = new Agenda(this);
    this.minds = new MindSystem(this);
    this.memory = new Memory(this);
    this.contain = new Containment(this);
  }

  /** Turn an entity's paper to a yaw (degrees) over a moment, optionally hopping while it turns. */
  turn(id: string, yaw: number, flip: boolean | undefined, hop: 'hop' | undefined, scriptId?: string): void {
    const s = this.startOwn(scriptId);
    s.running.push(new YawTask(id, yaw, 0.35, this, flip));
    this.scheduler.seal(s);
    if (hop) this.run([{ op: 'anim', id, name: 'hop', times: 1 }], `${scriptId ?? 'turn'}_hop`, s.cause);
  }

  /**
   * The player clicked or tapped a thing: a small reaction by kind; buildings with a door open or close it. On a
   * paper puppet, `part` is the piece that was hit and the reaction fits it: a hat gets knocked off, a hand waves,
   * a tail wags, a lid opens; a piece lying on its own jumps back onto its owner.
   */
  poke(id: string, part?: string): boolean {
    const e = this.world.get(id);
    if (!e || e.hidden) return false;
    if (!e.local) this.record({ type: 'poke', id, ...(part !== undefined ? { part } : {}) });
    const key = `poke:${id}`;
    if ((this.pokeUntil.get(key) ?? -1) > this.time) return false;
    this.pokeUntil.set(key, this.time + 0.6);
    const sid = `rule_poke_${this.nextKey()}`;
    // what the poke sets off (and its own event) is the poke's; an act run by it is a click of its own
    const done = this.withCause({ cmd: sid, actor: id, verb: 'poke' }, () => this.pokeNow(e, part, sid));
    // the player's arm gestures at it from where they stand (unless the act gave them a body to do it in, or they
    // sit or ride: a replay's poke does it again, so it is not logged)
    if (done && !e.local && !e.structure && this.world.has(id) && !this.world.has(PLAYER_BODY) && e.id !== this.world.player.held) this.playAsPlayer(gestureSteps(id), `gesture_${this.nextKey()}`);
    return done;
  }

  /** A task turning `id` (on the spot, over a moment) to face a place (a `use` of the player's rooted body). */
  turnToward(id: string, target: Target): Task {
    const e = this.world.get(id);
    const p = pointOf(this, target)?.at;
    const at = e ? this.world.worldPos(e) : null;
    let yaw = e?.yaw ?? 0;
    // (sat on something, it stays facing the way the seat does)
    if (e && !e.parent && p && at && Math.hypot(p[0] - at[0], p[2] - at[2]) > 1e-3) {
      const heading = (Math.atan2(p[0] - at[0], p[2] - at[2]) * 180) / Math.PI;
      yaw = figureOfEntity(e)?.view === 'side' ? heading + 90 : heading;
    }
    return new YawTask(id, yaw, 0.25, this, false);
  }

  /** The player's arm gestures at a thing they do something to from where they stand (a logged command of theirs:
   *  the action buttons run it beside what does the thing, when that gives them no body). */
  gesture(id: string): void {
    if (this.world.has(PLAYER_BODY) || !this.world.has(id)) return;
    const s = this.open(undefined, undefined, { actor: 'player', verb: 'gesture' });
    for (const st of gestureSteps(id)) this.append(s, st);
    this.seal(s);
  }

  /** When the player may swing again, when they last did, and how many swings the chain has had (swing.ts). */
  private swingReady = 0;
  private swingLast = -Infinity;
  private swingCount = 0;
  private swingUntil = 0;

  /** Whether a swing of the player's is under way (their body has what they hold: the swing button stays theirs). */
  get swinging(): boolean {
    return this.time < this.swingUntil && this.world.has(PLAYER_BODY);
  }

  /**
   * The player swings what they hold, at once, where they face (engine/swing.ts, universal rule 20): nothing is
   * targeted and nobody walks anywhere. A logged input: the engine gives them their body where they stand, its arm
   * sweeps (right to left, then back the other way on the next press of a chain, a chop when looking down) and
   * what the held thing's arc meets reacts by what the two are. `at` is the point looked at, if any: the swing
   * passes through its height. False with empty hands, riding or sitting, while another command has their body,
   * or before the last swing's sweep is done.
   */
  swing(at?: Vec3 | null): boolean {
    const w = this.world;
    if (this.time < this.swingReady - 1e-9 || this.mount) return false;
    const held = swingable(this);
    const had = w.get(PLAYER_BODY);
    this.pruneHijacks();
    if (!held || had?.parent || [...this.hijacks].some((id) => !this.swingScripts.has(id))) return false;
    // their body first (logged with who it is, so a replay makes the same one)
    if (!had && !this.embody()) return false;
    const body = w.get(PLAYER_BODY)!;
    const p = w.player;
    const fig = figureOfEntity(body);
    // a chain turns with them: the body faces where they look now
    if (had && !body.parent) body.yaw = bodyYawFor(p.yaw, fig?.view);
    if (this.time - this.swingLast > SWING_CHAIN_S) this.swingCount = 0;
    const tool = handsOf(this, PLAYER_BODY).r;
    const plan = tool ? planSwing(body, this.swingCount, p.pitch, at) : null;
    if (!plan || !tool) return false;
    this.record({ type: 'swing', ...(at ? { at: [at[0], at[1], at[2]] as Vec3 } : {}) });
    this.swingCount++;
    this.swingLast = this.time;
    this.swingReady = this.time + SWING_COOLDOWN_S;
    this.swingUntil = this.time + plan.total;
    // the swing's one script swings the arm and sweeps what is held through the world; their body is its while it runs
    const { script } = startSweep(this, { holder: PLAYER_BODY, tool, who: 'player', sever: true, scripted: false }, { from: plan.hitFrom, to: plan.hitTo, total: plan.total, arm: plan }, `swing_${this.nextKey()}`);
    this.hijacks.add(script.id);
    this.swingScripts.add(script.id);
    this.emit({ type: 'reach', id: PLAYER_BODY, hand: 'R', cause: script.cause });
    for (const id of this.swingScripts) if (!this.scheduler.scripts.has(id)) this.swingScripts.delete(id);
    return true;
  }
  /** The player's swings' own arm scripts (a new swing may start over one; never over another command). */
  private readonly swingScripts = new Set<string>();

  private pokeNow(e: Entity, part: string | undefined, sid: string): boolean {
    const id = e.id;
    const rng = this.rngFor('poke', id);
    const pick = (arr: string[]) => arr[Math.floor(rng() * arr.length)];
    // a piece lying on its own jumps back onto its owner, but a dead one's stays off (a head is a thing now), and the
    // dead only wobble where they lie (death.ts)
    const owner = typeof e.state.piece_of === 'string' ? this.world.get(e.state.piece_of) : undefined;
    if (owner && !isDead(owner)) {
      this.reattachPiece(id);
      this.emit({ type: 'poke', id });
      return true;
    }
    if (owner || isDead(e)) {
      this.run([{ op: 'anim', id, name: 'wobble', times: 1 }], sid);
      this.emit({ type: 'poke', id });
      return true;
    }
    // a broken gadget, a charred page: its act fizzles (sim/appliances.ts)
    const ooo = outOfOrder(e, this.props(e), 'poke');
    if (ooo) {
      this.run(fizzleSteps(id, ooo) as unknown as ResolvedStep[], sid);
      this.emit({ type: 'say', text: ooo.sigh, dur: 1.6 });
      this.emit({ type: 'poke', id });
      return true;
    }
    const rig = e.sprite.file ? this.rigs(e.sprite.file) : undefined;
    const piece = rig && part ? rig.pieces.find((p) => p.id === part) : undefined;
    if (piece && this.pokePiece(e, piece.id, piece.kind, !!piece.detach, sid)) {
      this.emit({ type: 'poke', id, part });
      return true;
    }
    // a code-drawn thing does its act (the next one in its cycle); without one, a reaction that fits it, with
    // words that fit the reaction. Nothing turns to face the player when clicked: it acts where it stands
    const fig = figureOfEntity(e);
    if (fig) {
      if (this.act(id, true)) {
        this.emit({ type: 'poke', id });
        return true;
      }
      const r = reactionFor(fig, rng);
      if (r.line) this.run([{ op: 'say', id, text: r.line, dur: 1.8 }], `${sid}_say`);
      this.emit({ type: 'poke', id, clip: r.clip });
      return true;
    }
    if (e.structure) {
      // the moving piece clicked works (a joint that follows another moves that one); a click on a small prop's
      // body works its main piece (the mailbox door, the lamp, the bin lid). Anything else is a knock: a building's
      // wall puffs dust, and a small prop with nothing that moves (a bench) shakes as well
      const s = e.structure;
      const all = movers(s);
      const lead = part ? (s.joints?.find((j) => j.id === part)?.follow ?? part) : undefined;
      const m = (lead ? all.find((x) => x.name === lead) : undefined) ?? (isPropGen(s.gen) ? all[0] : undefined);
      if (m) this.operate(id, m.name, 'toggle');
      else {
        const dust = { op: 'effect' as const, name: 'dust' as const, id, dur: 0.8 };
        this.run([isPropGen(s.gen) ? { op: 'par', do: [{ op: 'anim', id, name: 'shake', times: 1 }, dust] } : dust], sid);
      }
      this.emit({ type: 'poke', id, ...(m ? { part: m.name } : {}) });
      return true;
    } else if (e.kind === 'animal') {
      this.run([{ op: 'par', do: [{ op: 'anim', id, name: 'hop', times: 1 }, { op: 'say', id, text: pick(['!', '?', '!!']), dur: 1 }] }], sid);
    } else if (e.kind === 'human' || e.kind === 'humanoid') {
      this.run([{ op: 'par', do: [{ op: 'anim', id, name: 'nod', times: 1 }, { op: 'say', id, text: pick(['Hello!', 'Yes?', 'Oh, hi.', 'Hm?', 'Nice day.', 'Can I help you?']), dur: 1.8 }] }], sid);
    } else {
      this.run([{ op: 'anim', id, name: e.massClass === 'heavy' ? 'shake' : 'wobble', times: 1 }], sid);
    }
    this.emit({ type: 'poke', id });
    return true;
  }

  /** The part-by-part pokes. Returns false when the part has nothing special (the whole-thing poke runs). */
  private pokePiece(e: Entity, piece: string, kind: string, detachable: boolean, sid: string): boolean {
    const living = e.kind === 'human' || e.kind === 'humanoid' || e.kind === 'animal';
    const say = (text: string, dur = 1.4) => ({ op: 'say' as const, id: e.id, text, dur });
    const face = (expression: 'happy' | 'surprised' | 'angry' | 'laughing') => ({ op: 'set' as const, id: e.id, expression });
    const calm = { op: 'set' as const, id: e.id, expression: 'neutral' as const };
    const rng = this.rngFor('poke_piece', e.id);
    const pick = (arr: string[]) => arr[Math.floor(rng() * arr.length)];
    if (detachable) {
      const newId = this.uniqueId(`${e.id}_${piece}`);
      this.run([{ op: 'par', do: [{ op: 'detach', id: e.id, part: piece, newId }, ...(living ? [face('surprised'), say('Hey!')] : [])] }, { op: 'wait', dur: 1.2 }, ...(living ? [calm] : [])], sid);
      return true;
    }
    if (kind === 'door' || kind === 'lid') {
      const open = e.state[`open_${piece}`] !== true;
      e.state[`open_${piece}`] = open;
      this.emit({ type: 'stateChange', id: e.id, key: `open_${piece}`, value: open });
      return true;
    }
    if (!living) return kind === 'wheel' || kind === 'blade' || kind === 'clock_hand' ? (this.run([{ op: 'anim', id: e.id, name: 'wobble', times: 1 }], sid), true) : false;
    switch (kind) {
      case 'hand':
      case 'arm':
        this.run([{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'wave', times: 1 }, say(e.kind === 'animal' ? '!' : 'Hi!')] }], sid);
        return true;
      case 'tail':
        this.run([{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'wag', times: 2 }, face('happy')] }, { op: 'wait', dur: 1.5 }, calm], sid);
        return true;
      case 'wing':
        this.run([{ op: 'anim', id: e.id, name: 'flap', times: 2 }], sid);
        return true;
      case 'leg':
      case 'foot':
        this.run([{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'hop', times: 1 }, say(e.kind === 'animal' ? '!?' : 'Ow!', 1)] }], sid);
        return true;
      case 'body':
        this.run([{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'laugh', times: 1 }, say(e.kind === 'animal' ? '!!' : 'Hehe!', 1.2)] }], sid);
        return true;
      case 'eye':
      case 'pupil':
      case 'brow':
        this.run([{ op: 'par', do: [face('angry'), say(e.kind === 'animal' ? '!' : 'Hey, my eye!', 1.2)] }, { op: 'wait', dur: 1.2 }, calm], sid);
        return true;
      case 'head':
      case 'hair':
      case 'mouth':
      case 'ear': {
        const greet = e.kind === 'animal' ? pick(['!', '?', '!!']) : pick(['Hello!', 'Yes?', 'Oh, hi.', 'Hm?', 'Nice day.']);
        this.run([{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'nod', times: 1 }, face('happy'), say(greet, 1.6)] }, { op: 'wait', dur: 1.2 }, calm], sid);
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * Move a structure's moving pieces to a state: "open" a door, "up" a flag, "off" a lamp, "down" a bucket, or
   * "toggle" (or nothing) for the other state, or a fraction from a v2 `operate` (at least 0.5: the second state, the
   * open, down or lit one, whatever its words). A name can reach several ("windows", "shutters"). Opening a window
   * opens its shutters too, and closing shutters closes the window behind them. False when nothing matched.
   */
  operate(id: string, part: string, to?: string | number): boolean {
    const e = this.world.get(id);
    if (e && !e.structure) return this.operateFigure(e, part, typeof to === 'number' ? (to >= 0.5 ? 'open' : 'close') : to);
    const s = e?.structure;
    if (!e || !s) return false;
    const found = findMovers(s, part);
    if (!found.length) return false;
    const current = found.every((m) => moverState(e, m) === 1) ? 1 : 0;
    const all = movers(s);
    const set = (m: Mover, v: 0 | 1) => {
      if (moverState(e, m) === v) return;
      e.state[m.key] = v === 1;
      this.emit({ type: 'stateChange', id, key: m.key, value: v === 1 });
    };
    let any = false;
    for (const m of found) {
      const want = typeof to === 'number' ? (to >= 0.5 ? 1 : 0) : wantedState(m, to, found.length > 1 ? current : moverState(e, m));
      if (want === null) continue;
      any = true;
      const n = /^(window|shutters)_(\d+)$/.exec(m.name);
      if (n) {
        // a window and its shutters can't both be shut over each other
        const other = all.find((x) => x.name === (n[1] === 'window' ? `shutters_${n[2]}` : `window_${n[2]}`));
        if (other && n[1] === 'window' && want === 1) set(other, 0);
        if (other && n[1] === 'shutters' && want === 1) set(other, 0);
      }
      set(m, want);
    }
    return any;
  }

  /**
   * Work a code-drawn thing's movers: "open" the fridge door, "on" the propeller, "out" the drawer, "toggle" the
   * lamp. A name reaches every mover it starts (door -> doorL, doorR; wheels -> wheel1..4) or one of its kind
   * (light, propeller); "all" reaches them all. False when nothing matched.
   */
  private operateFigure(e: Entity, part: string, to?: string): boolean {
    const fig = figureOfEntity(e);
    if (!fig) return false;
    const found = moversNamed(fig, part);
    if (!found.length) return false;
    const stateOf = (p: FigPart) => (typeof e.state[`op_${p.name}`] === 'boolean' ? (e.state[`op_${p.name}`] as boolean) : !!p.mover!.on);
    const current = found.every(stateOf);
    const t = (to ?? 'toggle').toLowerCase();
    const ON = ['open', 'on', 'start', 'go', 'run', 'spin', 'out', 'lit', 'light', 'extend', 'pull', 'unlock'];
    const OFF = ['close', 'closed', 'shut', 'off', 'stop', 'in', 'dark', 'retract', 'push', 'lock'];
    // up and down follow which way the part moves: a lever that slides down is "on" when down
    const goesDown = found.every((p) => (p.mover!.amount ?? 1) < 0);
    const UP = ['up', 'raise', 'lift'], DOWN = ['down', 'lower'];
    const v = ON.includes(t) ? true : OFF.includes(t) ? false : UP.includes(t) ? !goesDown : DOWN.includes(t) ? goesDown : !current;
    const steps: ResolvedAction[] = [];
    for (const p of found) {
      if (stateOf(p) === v) continue;
      const m = p.mover!;
      const ax = m.axis ?? (m.kind === 'slide' ? 'z' : m.kind === 'spin' ? 'z' : 'x');
      const vec = (k: number): Vec3 => [ax === 'x' ? k : 0, ax === 'y' ? k : 0, ax === 'z' ? k : 0];
      const amount = m.amount ?? (m.kind === 'swing' ? 100 : m.kind === 'spin' ? 720 : m.kind === 'slide' ? 0.3 : 0);
      // a part that starts open (on: true) is open by default, with no pose of its own: give it one first, so
      // closing it swings it shut instead of snapping
      if (m.on && typeof e.state[`op_${p.name}`] !== 'boolean' && !e.pose?.[p.name]) {
        const start = m.kind === 'swing' ? { r: vec(amount) } : m.kind === 'slide' ? { t: vec(amount) } : m.kind === 'spin' ? { w: vec(amount) } : null;
        if (start) e.pose = { ...(e.pose ?? {}), [p.name]: start };
      }
      e.state[`op_${p.name}`] = v;
      this.emit({ type: 'stateChange', id: e.id, key: `op_${p.name}`, value: v });
      if (m.kind === 'swing') steps.push({ op: 'pose', id: e.id, part: p.name, rot: vec(v ? amount : 0), dur: 0.5 });
      else if (m.kind === 'slide') steps.push({ op: 'pose', id: e.id, part: p.name, move: vec(v ? amount : 0), dur: 0.4 });
      else if (m.kind === 'spin') steps.push({ op: 'pose', id: e.id, part: p.name, spin: vec(v ? amount : 0), dur: 0 });
    }
    // every part moves at once (a Ferris wheel's cabins), in scripts of ten side by side
    for (let i = 0; i < Math.min(steps.length, 40); i += 10) this.run([{ op: 'par', do: steps.slice(i, i + 10) }], `rule_operate_${this.nextKey()}`);
    return true;
  }

  /**
   * Run a code-drawn thing's act for a click: the next entry of its click cycle. False when it has none.
   * `byPlayer`: the player clicked it (a poke), so an act of someone getting on it is theirs (body.ts castPlayer).
   */
  act(id: string, byPlayer = false): boolean {
    const e = this.world.get(id);
    const fig = e ? figureOfEntity(e) : null;
    const v2 = fig?.act?.v2?.click;
    const cycle = fig?.act?.click;
    if (!e || isDead(e) || !(v2?.length || cycle?.length)) return false;
    // one act at a time: a click while it is still going (the toaster toasting) lets it finish
    const going = this.actScripts.get(id);
    if (going && this.scheduler.scripts.has(going)) return true;
    const n = typeof e.state.act_n === 'number' ? e.state.act_n : 0;
    if (v2?.length) {
      // a figure with v2 programs runs them (§3.6): the next of its cycle, bound to it
      e.state.act_n = (n + 1) % v2.length;
      const sid = `act_${id}_${this.nextKey()}`;
      // clicked by the player, an act of someone getting on it (the top bunk, the seat) is theirs, in their body
      const mine = byPlayer ? castPlayer(v2[n % v2.length], id, isPersonWord) : null;
      if (mine) {
        this.playAsPlayer(mine, sid);
        this.actScripts.set(id, sid);
        return true;
      }
      const cause: Cause = { cmd: sid, actor: id, verb: 'click' };
      const s = this.withCause(cause, () => this.runBound(e, v2[n % v2.length], sid, cause));
      if (s) this.actScripts.set(id, sid);
      return true;
    }
    if (!cycle?.length) return false;
    e.state.act_n = (n + 1) % cycle.length;
    // an act plays where the thing stands and ends facing the way it began: a "face" step on itself (the player
    // or anything else) is dropped
    const keep = (st: ResolvedStep): ResolvedStep | null => {
      if (st.op === 'par') {
        const inner = st.do.map((x) => keep(x as ResolvedStep)).filter((x): x is ResolvedStep => !!x);
        return inner.length ? ({ ...st, do: inner } as ResolvedStep) : null;
      }
      if (st.op !== 'set' || st.id !== id || st.face === undefined) return st;
      const { face: _face, ...rest } = st;
      return Object.keys(rest).some((k) => !['op', 'id', 'delay', 'dur'].includes(k)) ? (rest as ResolvedStep) : null;
    };
    const sid = `act_${id}_${this.nextKey()}`;
    const cause: Cause = { cmd: sid, actor: id, verb: 'click' };
    const steps = this.withCause(cause, () => this.prepareAct(e, cycle[n % cycle.length]))
      .map(keep)
      .filter((x): x is ResolvedStep => !!x);
    this.actScripts.set(id, sid);
    this.run(steps, sid, cause);
    return true;
  }

  /** Run a code-drawn thing's act setup (once): what a demo world shows it with (bread in the toaster). */
  setupAct(id: string): boolean {
    const e = this.world.get(id);
    const fig = e ? figureOfEntity(e) : null;
    const v2 = fig?.act?.v2;
    const setup = v2 ? v2.setup : fig?.act?.setup;
    if (!e || !setup?.length || e.state.act_setup === true) return false;
    e.state.act_setup = true;
    const sid = `act_setup_${id}_${this.nextKey()}`;
    const cause: Cause = { cmd: sid, actor: id, verb: 'setup' };
    if (v2) {
      // v2 setup steps run as the thing's own program (verb setup), with only `self` and the refs they make
      const prog: Program = { v: 2, class: 'thing', verb: 'setup', roles: { self: {} }, steps: setup as Step2[] };
      this.withCause(cause, () => this.runBound(e, prog, sid, cause));
      return true;
    }
    this.run(this.withCause(cause, () => this.prepareAct(e, setup as Step[])), sid, cause);
    return true;
  }

  /** Each thing's act refs (what its spawns and detaches were called), kept across its clicks so a later click
   *  finds what an earlier one made: the package's second click sinks the teddy its first click spawned (§3.7). */
  private readonly actRefs = new Map<string, Map<string, string>>();

  /** A thing's kept act refs (made on first use). */
  private refsOf(id: string): Map<string, string> {
    let refs = this.actRefs.get(id);
    if (!refs) this.actRefs.set(id, (refs = new Map()));
    return refs;
  }

  /** Bind a thing's v2 program and run it as a script of the engine's own (an act: not logged; its click is). */
  private runBound(e: Entity, prog: Program, sid: string, cause: Cause): Script | null {
    const bound = this.prepareAct(e, prog);
    if (!bound) return null;
    const refs = this.refsOf(e.id);
    const s = this.startV2(bound, sid, cause);
    s.refs = refs;
    // the refs its earlier clicks kept, for the things still here
    for (const [ref, id] of refs) if (this.world.has(id) && !s.vars.has(ref)) s.vars.set(ref, { k: 'ent', ids: [id] });
    return s;
  }

  /** A bound program's script: language 2, its roles as names, its setup then its steps. */
  private startV2(bound: BoundProgram, sid: string | undefined, cause?: Cause): Script {
    const s = this.startOwn(sid, cause);
    s.lang = 2;
    s.cls = bound.prog.class;
    s.verb = bound.prog.verb;
    s.t0 = this.time;
    for (const [k, v] of bound.vars) s.vars.set(k, v);
    if (bound.prog.pre?.length) {
      // a program with preconditions runs as a call of it, so they are planned first (plan.ts); its setup first
      for (const st of bound.setup) this.scheduler.append(s, st);
      s.running.push(new CallTask(this, s, { op: 'call', verb: bound.prog.verb, roles: {} }, { ...bound, setup: [] }));
      s.verb = undefined;
    } else for (const st of [...bound.setup, ...bound.steps]) this.scheduler.append(s, st);
    this.scheduler.seal(s);
    return s;
  }

  /**
   * Run a v2 program with its roles bound to these things (role -> entity id, or a `many` role's ids): a script of
   * the engine's own. Null after a coded warning when it does not bind. Programs it calls come from `programs`.
   */
  runProgram(prog: Program, roles: Record<string, string | readonly string[]>, opts: { id?: string; cause?: Cause } = {}): Script | null {
    const sid = opts.id ?? `prog_${prog.verb}_${this.nextKey()}`;
    const self = roles.self;
    const actor = typeof self === 'string' ? self : self?.[0];
    const cause: Cause = opts.cause ?? { cmd: sid, ...(actor ? { actor } : {}), verb: prog.verb };
    const bound = this.withCause(cause, () => bindProgram(this, prog, roles, { label: prog.verb }));
    return bound ? this.startV2(bound, sid, cause) : null;
  }

  /**
   * An act's steps made runnable for one thing: `self` becomes its id, `self.<socket>` whatever sits in that
   * socket (a step on it repeats for each), refs of things it spawns or takes off get fresh ids (and keep them for
   * its later clicks), and spawned words are resolved. A step that names something not there is skipped with a
   * `STEP_SKIPPED` warning, one on an empty socket with `EMPTY`; a number the parser clamps warns `CLAMPED`.
   */
  prepareAct(e: Entity, steps: Step[]): ResolvedStep[];
  /** A v2 program bound to a thing (§3.7): `self` is the thing, the refs its earlier clicks kept are names its steps
   *  may use; null after a coded warning when it does not bind. */
  prepareAct(e: Entity, prog: Program): BoundProgram | null;
  prepareAct(e: Entity, what: Step[] | Program): ResolvedStep[] | BoundProgram | null {
    if (!Array.isArray(what)) {
      const refs = this.refsOf(e.id);
      return bindProgram(this, what, { self: e.id }, { names: [...refs.keys()], label: `${e.word}'s ${what.verb}` });
    }
    const steps = what;
    let refs = this.actRefs.get(e.id);
    if (!refs) this.actRefs.set(e.id, (refs = new Map()));
    const known = refs;
    const of = `${e.word}'s act`;
    /** The things a name stands for (an empty list: a socket nobody is in), or null when it names nothing there. */
    const ids = (v: string): string[] | null => {
      if (v === 'self') return [e.id];
      if (v === 'player' || v === 'me') return ['player'];
      if (v.startsWith('self.')) {
        // what sits on that anchor; a v1 socket name means its anchor (a person's `hand` is handR)
        const fig = figureOfEntity(e);
        const name = (fig && v1AnchorName(fig, v.slice(5))) || v.slice(5);
        return this.world.children(e.id).filter((c) => c.anchor === `@${name}`).map((c) => c.id);
      }
      const r = known.get(v);
      if (r && (this.world.has(r) || this.reserved.has(r))) return [r];
      return this.world.has(v) ? [v] : null;
    };
    /** The one thing a field names; null after a warning when there is none (the step is skipped). */
    const first = (op: string, field: string, v: string): string | null => {
      const got = ids(v);
      if (got === null) this.warn('STEP_SKIPPED', `${of}: skipped a ${op}: its ${field} "${v}" is not there`);
      else if (!got.length) this.warn('EMPTY', `${of}: a ${op} on "${v}" found nobody there`);
      return got?.[0] ?? null;
    };
    const place = <P extends { of?: string }>(op: string, p: P): P | null => {
      if (!p || typeof p !== 'object' || typeof p.of !== 'string') return p;
      const to = first(op, 'place', p.of);
      return to === null ? null : { ...p, of: to };
    };
    const one = (a: Action): ResolvedAction[] => {
      const x = structuredClone(a) as Record<string, unknown> & { op: string };
      if (x.op === 'spawn') {
        const res = this.resolveWord(String(x.word));
        if (!res) {
          this.warn('STEP_SKIPPED', `${of}: skipped a spawn: no thing is called "${String(x.word)}"`);
          return [];
        }
        const at = place('spawn', (x.at ?? { rel: 'near', of: 'self' }) as { of?: string });
        if (!at) return [];
        const id = this.uniqueId(`${e.id}_${String(x.ref)}`);
        this.reserved.add(id);
        known.set(String(x.ref), id);
        return [{ ...(x as object), at, ref: String(x.ref), id, res } as ResolvedAction];
      }
      if (x.op === 'detach') {
        const owner = first('detach', 'id', String(x.id));
        if (!owner) return [];
        const newId = this.uniqueId(`${owner}_${String(x.part)}`);
        this.reserved.add(newId);
        if (typeof x.ref === 'string') known.set(x.ref, newId);
        return [{ ...(x as object), id: owner, newId } as ResolvedAction];
      }
      for (const k of ['at', 'to'] as const) {
        if (!x[k] || typeof x[k] !== 'object') continue;
        const p = place(x.op, x[k] as { of?: string });
        if (!p) return [];
        x[k] = p;
      }
      if (typeof x.face === 'string' && x.face !== 'player') {
        const f = first(x.op, 'face', x.face);
        if (!f) return [];
        x.face = f;
      }
      if (x.op === 'attach' && typeof x.to === 'string') {
        const t = first('attach', 'target', x.to);
        if (!t) return [];
        x.to = t;
      }
      if (x.op === 'set' && typeof x.word === 'string') {
        // turning into another thing: resolve the word now, like the server does for scripts
        const res = this.resolveWord(x.word);
        if (res) x.res = res;
        else {
          this.warn('STEP_SKIPPED', `${of}: a set could not turn it into "${x.word}", which has no figure`);
          delete x.word;
        }
      }
      if (typeof x.id !== 'string') return [x as unknown as ResolvedAction];
      const got = ids(x.id);
      if (got === null) this.warn('STEP_SKIPPED', `${of}: skipped a ${x.op}: "${x.id}" is not there`);
      else if (!got.length) this.warn('EMPTY', `${of}: a ${x.op} on "${x.id}" found nobody there`);
      return (got ?? []).map((id) => ({ ...(x as object), id }) as ResolvedAction);
    };
    /** A par of more actions than a par may hold runs its first MAX_PAR, loudly. */
    const cut = (all: ResolvedAction[]): ResolvedAction[] => {
      if (all.length > MAX_PAR) this.warn('BUDGET_STEPS', `${of}: a step of ${all.length} actions at once runs only its first ${MAX_PAR}`);
      return all.slice(0, MAX_PAR);
    };
    const out: ResolvedStep[] = [];
    for (const raw of steps) {
      // the same parsing scripts from the model get: defaults filled in, numbers clamped, nonsense dropped
      const parsed = StepSchema.safeParse(raw);
      if (!parsed.success) {
        this.warn('STEP_SKIPPED', `${of}: skipped a step that does not parse: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
        continue;
      }
      for (const c of clampsIn(raw, parsed.data)) this.warn('CLAMPED', `${of}: ${parsed.data.op} ${c}`);
      const s = parsed.data;
      if (s.op === 'par') {
        const all = cut(s.do.flatMap(one));
        if (all.length) out.push({ op: 'par', do: all });
      } else {
        const all = one(s);
        if (all.length === 1) out.push(all[0]);
        else if (all.length > 1) out.push({ op: 'par', do: cut(all) });
      }
    }
    return out;
  }

  /**
   * Take a piece off a rigged drawing or a structure: it becomes its own entity (drawn from the same picture, or
   * built from the same parts) at the spot it was, and its owner shows without it. Returns the new id, or null
   * when there is no such piece.
   */
  detachPiece(id: string, part: string, newId = `${id}_${part}`): string | null {
    const e = this.world.get(id);
    if (e?.structure) return this.detachStructurePiece(e, e.structure, part, newId);
    const fig = e ? figureOfEntity(e) : null;
    if (e && fig) {
      const got = this.detachFigurePiece(e, fig, part, newId);
      if (got) return got;
    }
    if (!e?.sprite.file) return null;
    const rig = this.rigs(e.sprite.file);
    const piece = rig ? findPiece(rig, part) : undefined;
    if (!rig || !piece || !piece.parent || e.state[`off_${piece.id}`] === true) return null;
    const tall = renderHeight(e);
    const [x0, y0, x1, y1] = piece.bbox;
    // where the piece sits on its owner's paper: across its right axis, up from its feet
    let across = ((x0 + x1) / 2 - 0.5) * (rig.w / rig.h) * tall;
    if (e.flip) across = -across;
    const yaw = (e.yaw ?? 0) * DEG;
    const at = this.world.worldPos(e);
    const pos: Vec3 = [at[0] + Math.cos(yaw) * across, at[1] + (1 - y1) * tall, at[2] - Math.sin(yaw) * across];
    const word = piece.detach ?? piece.kind;
    const heightM = Math.max(0.05, (y1 - y0) * tall);
    const sprite = { file: e.sprite.file, w: Math.max(1, Math.round((x1 - x0) * rig.w)), h: Math.max(1, Math.round((y1 - y0) * rig.h)), piece: piece.id };
    const pieceEntity: Entity = {
      id: this.reserved.delete(newId) && !this.world.has(newId) ? newId : this.world.has(newId) ? this.uniqueId(newId) : newId,
      word,
      label: word,
      sprite,
      pos,
      flip: e.flip,
      scale: 1,
      heightM,
      tilt: 0,
      state: { piece_of: e.id, piece: piece.id },
      effects: [],
      kind: 'object',
      solid: false,
      massClass: massClassFor('object', heightM),
      huge: false,
      createdAt: this.time,
      ...(e.yaw !== undefined ? { yaw: e.yaw } : {}),
    };
    if (!this.world.add(pieceEntity)) return null;
    e.state[`off_${piece.id}`] = true;
    this.emit({ type: 'stateChange', id: e.id, key: `off_${piece.id}`, value: true });
    this.emit({ type: 'spawn', id: pieceEntity.id });
    return pieceEntity.id;
  }

  /** A code-drawn thing's piece (the slice of a yam, a cork, a hat) comes off as a figure of its own, where it was. */
  private detachFigurePiece(e: Entity, fig: Figure, part: string, newId: string): string | null {
    const p = findPart(fig, part);
    // a part hung from the figure's root comes off only when its author made it a piece and the rest stays
    // (the declaration's quill), or when it is a wheel (a car's wheel rolls off); never the body itself
    const root = !!p && !p.parent && (!(p.piece || kindOf(fig, p.name) === 'wheel') || !fig.parts.some((q) => !q.parent && q.name !== p.name));
    if (!p || e.state[`off_${p.name}`] === true || root) return null;
    // a part of a piece that is already off came off with it
    const byName = new Map(fig.parts.map((q) => [q.name, q]));
    for (let a = p.parent ? byName.get(p.parent) : undefined; a; a = a.parent ? byName.get(a.parent) : undefined) if (e.state[`off_${a.name}`] === true) return null;
    const piece = pieceFigure(fig, p.name);
    if (!piece) return null;
    // the piece's origin in the owner's figure space, posed as the owner is now, then into the world
    const o = solveFigure(fig).get(p.name)!;
    const lift = piece.origin[1] - o.T[1];
    const at = this.world.worldPos(e);
    const a = restFacing(e, fig) * DEG;
    const k = e.scale;
    const lx = piece.origin[0], lz = piece.origin[2];
    const pos: Vec3 = [at[0] + (lx * Math.cos(a) + lz * Math.sin(a)) * k, at[1] + (o.T[1] + lift) * k, at[2] + (-lx * Math.sin(a) + lz * Math.cos(a)) * k];
    void applyM;
    const word = piece.fig.key;
    const pe: Entity = {
      id: this.reserved.delete(newId) && !this.world.has(newId) ? newId : this.world.has(newId) ? this.uniqueId(newId) : newId,
      word,
      label: p.name,
      sprite: { file: null, w: 1, h: 1 },
      pos,
      flip: e.flip,
      scale: e.scale,
      heightM: piece.fig.heightM,
      tilt: 0,
      state: { piece_of: e.id, piece: p.name },
      effects: [],
      kind: 'object',
      solid: false,
      massClass: massClassFor('object', piece.fig.heightM),
      huge: false,
      createdAt: this.time,
      ...(e.yaw !== undefined ? { yaw: e.yaw } : {}),
    };
    if (!this.world.add(pe)) return null;
    e.state[`off_${p.name}`] = true;
    this.emit({ type: 'stateChange', id: e.id, key: `off_${p.name}`, value: true });
    this.emit({ type: 'spawn', id: pe.id });
    return pe.id;
  }

  /** A structure's named piece (roof, chimney, door, lantern) comes off as a structure of its own. */
  private detachStructurePiece(e: Entity, s: Structure, part: string, newId: string): string | null {
    const name = findPieceName(s, part);
    const idx = name ? pieceParts(s, name) : [];
    if (!name || !idx.length || idx.length === s.parts.length) return null;
    const take = new Set(idx);
    const moved = idx.map((i) => structuredClone(s.parts[i]));
    // the piece's own frame: centred on its footprint, standing on its lowest point
    const ext = new Parts();
    for (const p of moved) ext.add(structuredClone(p));
    const { minX, maxX, minZ, maxZ, maxY } = ext.extent;
    const cx = round((minX + maxX) / 2);
    const cz = round((minZ + maxZ) / 2);
    const cy = round(Math.min(...moved.map((p) => p.pos[1])));
    for (const p of moved) p.pos = [round(p.pos[0] - cx), round(p.pos[1] - cy), round(p.pos[2] - cz)];
    const piece: Structure = { gen: 'piece', params: { of: e.id, name }, parts: moved, bounds: { w: round(maxX - minX), h: round(Math.max(0.05, maxY - cy)), d: round(Math.max(0.05, maxZ - minZ)) }, ...(s.ink ? { ink: s.ink } : {}) };
    const yaw = e.yaw ?? 0;
    const at = this.world.worldPos(e);
    const off = rotateY([cx * e.scale, cy * e.scale, cz * e.scale], yaw * DEG);
    const pe = structureEntity(this.reserved.delete(newId) && !this.world.has(newId) ? newId : this.world.has(newId) ? this.uniqueId(newId) : newId, name, piece, [at[0] + off[0], at[1] + off[1], at[2] + off[2]], yaw, this.time, name);
    pe.scale = e.scale;
    pe.massClass = massClassFor('object', piece.bounds.h);
    pe.solid = Math.max(piece.bounds.w, piece.bounds.d) > 0.6;
    pe.state = { piece_of: e.id, piece: name, piece_x: cx, piece_y: cy, piece_z: cz };
    if (!this.world.add(pe)) return null;
    e.structure = { ...s, parts: s.parts.filter((_, i) => !take.has(i)) };
    e.state[`off_${name}`] = true;
    this.emit({ type: 'stateChange', id: e.id, key: `off_${name}`, value: true });
    this.emit({ type: 'spawn', id: pe.id });
    return pe.id;
  }

  /** Put a piece back on its owner (id is the piece, or its owner with a part name). */
  reattachPiece(id: string, part?: string): boolean {
    let piece = this.world.get(id);
    if (piece && typeof piece.state.piece_of !== 'string' && part) {
      const owner = piece;
      const rig = owner.sprite.file ? this.rigs(owner.sprite.file) : undefined;
      const words = part.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      const fig = figureOfEntity(owner);
      // a model's part goes by the name detach found for it ("hat" took off "hat_wizard_2")
      const want = fig ? (findPart(fig, part)?.name ?? part) : rig ? findPiece(rig, part)?.id : owner.structure ? undefined : part;
      const pieces = this.world.list().filter((x) => x.state.piece_of === owner.id);
      piece =
        pieces.find((x) => (want ? x.state.piece === want : !owner.structure || words.some((w) => w === x.state.piece || `${w}`.replace(/s$/, '') === x.state.piece))) ??
        (fig || !rig ? pieces.find((x) => typeof x.state.piece === 'string' && words.some((w) => w.length >= 2 && (x.state.piece as string).toLowerCase().startsWith(w))) : undefined);
    }
    if (!piece || typeof piece.state.piece_of !== 'string') return false;
    const owner = this.world.get(piece.state.piece_of);
    const pid = String(piece.state.piece);
    if (owner?.structure && piece.structure) {
      const [ox, oy, oz] = [Number(piece.state.piece_x) || 0, Number(piece.state.piece_y) || 0, Number(piece.state.piece_z) || 0];
      const back = piece.structure.parts.map((p) => ({ ...structuredClone(p), pos: [round(p.pos[0] + ox), round(p.pos[1] + oy), round(p.pos[2] + oz)] as [number, number, number] }));
      owner.structure = { ...owner.structure, parts: [...owner.structure.parts, ...back] };
    }
    this.removeEntity(piece.id, 'pop');
    if (owner) {
      delete owner.state[`off_${pid}`];
      this.emit({ type: 'stateChange', id: owner.id, key: `off_${pid}`, value: false });
      // a head put back on: a body knocked out comes round and gets up (a dead one stays dead: death.ts)
      const fig = figureOfEntity(owner);
      const k = fig ? kindOf(fig, pid) : undefined;
      const up = owner.state.knocked_out === true && !isDead(owner) && (k === 'head' || k === 'neck');
      this.run([...(up ? [{ op: 'set' as const, id: owner.id, state: { knocked_out: false }, dur: 0.5 }] : []), { op: 'anim', id: owner.id, name: 'bounce', times: 1 }], `rule_reattach_${this.nextKey()}`);
    }
    return true;
  }

  /** Height of whatever the player stood on after the last `collidePlayer` (0 = the meadow). */
  playerGround = 0;

  /**
   * Move the player out of big solid things and structure walls, and let the rules react to whatever was touched.
   * Also records the height the player can stand on where they ended up in `playerGround`.
   */
  collidePlayer(pos: Vec3 = this.world.player.pos): Bump[] {
    const bumps = resolvePlayerCollisions(this.world, pos);
    this.bump(bumps);
    this.playerGround = resolvePlayerVsStructures(this.world, pos, this.world.ground(pos[0], pos[2])).support;
    return bumps;
  }

  on(fn: (e: EngineEvent) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  /** Tell the listeners; an event without a cause gets the cause of whatever is happening now. */
  emit(e: EngineEventBody & { cause?: Cause }): void {
    const ev = (e.cause ? e : { ...e, cause: this.cause() }) as EngineEvent;
    // what the living remember: their state changes, what they own, talk turns (mind/memory.ts)
    if (ev.type === 'stateChange' || ev.type === 'say') this.memory?.observe(ev);
    // who shut a living thing in, and what its box did to it (contain.ts)
    if (ev.type === 'stateChange' || ev.type === 'attach') this.contain?.observe(ev);
    for (const l of this.listeners) l(ev);
  }

  /** A coded warning (codes.ts), with the cause of whatever is happening now unless one is given. */
  warn(code: WarnCode, msg: string, cause?: Cause): void {
    this.emit({ type: 'warn', code, msg, ...(cause ? { cause } : {}) });
  }

  /** Causes pushed by `withCause`, innermost last. */
  private readonly causes: Cause[] = [];

  /** What led to what is happening now: the innermost `withCause`, else the script being advanced, else nothing
   *  (a frame's own work: idle life, the player bumping into things). */
  cause(): Cause {
    return this.causes[this.causes.length - 1] ?? this.scheduler.current?.cause ?? {};
  }

  /** Run `fn` with `cause` as the cause of everything it emits and every script it starts. */
  withCause<T>(cause: Cause, fn: () => T): T {
    this.causes.push(cause);
    try {
      return fn();
    } finally {
      this.causes.pop();
    }
  }

  /** The cause a new script gets: the one given, else the chain it was started from (a door an act's operate
   *  swings, a dust puff a landing raises), else a command of its own. */
  private causeFor(id: string, cause?: Cause): Cause {
    if (cause) return { ...cause, cmd: cause.cmd ?? id };
    const now = this.cause();
    return now.cmd ? now : { ...now, cmd: id };
  }

  nextKey(): string {
    return `${++this.keySeq}`;
  }

  get busy(): boolean {
    return this.scheduler.busy;
  }

  /** Start a reach (engine/ik.ts) as a script of its own, for tests, the console and v1 callers. The act
   *  language's `reach` step makes its task with startReach instead. */
  reach(args: ReachArgs): ReachTask {
    return runReach(this, args);
  }

  /** A frame of `dt` seconds: with `fixedStep`, as many fixed steps as real time has room for; else one step of
   *  `dt` (the client's frame-driven clock, until the end of 1c). */
  update(dt: number): void {
    if (this.fixedStep) this.advance(dt);
    else this.logic(dt);
  }

  /** Real time passes: run every whole 1/30 s step it makes room for, keep the rest for next time (`alpha`).
   *  Returns how many steps ran. The caller caps `realDt` (the client clamps frames to 0.1 s). */
  advance(realDt: number): number {
    this.acc += realDt;
    let n = 0;
    // a hair short of a whole step counts, so 20 frames of 1/20 s make 30 steps however the sums round
    while (this.acc >= STEP_S - 1e-9) {
      this.acc -= STEP_S;
      this.world.markStep();
      this.step();
      n++;
    }
    if (n) this.world.markStepped();
    this.alpha = Math.min(1, Math.max(0, this.acc / STEP_S));
    this.world.drawAlpha = this.alpha;
    return n;
  }

  /** One fixed logic step. */
  step(): void {
    this.logic(STEP_S);
  }

  private logic(dt: number): void {
    this.notePlayer();
    // where things stand is filed afresh each step (grid.ts)
    this.world.grid.invalidate();
    this.time += dt;
    for (const id of this.scheduler.update(dt)) this.emit({ type: 'scriptDone', id });
    this.agenda.tick(dt);
    this.rideState = rideStep(this, this.rideState, this.steering, dt);
    this.driveBody();
    this.carry();
    this.rules.magnets();
    // this tick's reservations, granted together in sorted holder id order (§1.8)
    this.occupancy.flush();
    this.kernel.update(dt);
    this.contain.tick();
    this.budgets();
    this.minds.tick();
    for (const e of this.world.list()) {
      if (e.ttl !== undefined && this.time - e.createdAt > e.ttl) this.removeEntity(e.id, 'fade');
    }
    this.tick++;
    if (this.log) this.log.end = this.tick;
  }

  /** Commands over a budget stop (engine/budget.ts): one that ran too many steps or made too many things, and a
   *  v2 command running past 60 s (§3.9, TIMEOUT). Its lead says why. */
  private budgets(): void {
    for (const s of [...this.scheduler.scripts.values()]) {
      if (s.lang !== 2 || s.finished) continue;
      if (s.over) stopOver(this, s, s.over);
      else if (this.time - s.t0 > MAX_COMMAND_S) {
        this.warn('TIMEOUT', `${s.id} ran past ${MAX_COMMAND_S} s and was stopped`, s.cause);
        stopOver(this, s, 'time');
      }
    }
  }

  /** The world's seed: `World.seed`, else a hash of its slug. */
  get seed(): number {
    return this.world.seed ?? hash32(this.world.slug);
  }

  /**
   * A random stream for one place that draws: seeded by the world, the command (else the logic tick), the entity
   * and a salt naming the place, so no draw shifts another and a replay draws the same numbers.
   */
  rngFor(salt: string, entityId = '', commandId?: string): () => number {
    return makeRng(hash32(this.seed, commandId !== undefined ? `c${commandId}` : this.tick, entityId, salt));
  }

  /* ----- inputs: everything from outside that changes shared state comes in here, so the log can record it ----- */

  /** Start recording this engine's inputs (it must not have stepped yet: a log replays from the world it began on). */
  startLog(log: CommandLog): CommandLog {
    if (this.tick !== 0) throw new Error(`command log: start it before the first step (this engine is at tick ${this.tick})`);
    this.log = log;
    this.loggedPlayer = null;
    return log;
  }

  private record(input: LogInput): void {
    if (!this.log || this.muted) return;
    this.notePlayer();
    this.log.push(this.tick, input);
  }

  /** The player moved or looked round since it was last logged: log where it is now. */
  private notePlayer(): void {
    if (!this.log) return;
    const p = this.world.player;
    const l = this.loggedPlayer;
    if (l && l.pos[0] === p.pos[0] && l.pos[1] === p.pos[1] && l.pos[2] === p.pos[2] && l.yaw === p.yaw && l.pitch === p.pitch) return;
    this.loggedPlayer = { pos: [...p.pos], yaw: p.yaw, pitch: p.pitch };
    this.log.push(this.tick, { type: 'player', pos: [...p.pos], yaw: p.yaw, pitch: p.pitch });
  }

  /** The engine moved the player itself (following their body), which a replay does the same: not an input. */
  private notedPlayer(): void {
    if (!this.log || !this.loggedPlayer) return;
    const p = this.world.player;
    this.loggedPlayer = { pos: [...p.pos], yaw: p.yaw, pitch: this.loggedPlayer.pitch };
  }

  /** Put the player somewhere (a replay does; the client moves `world.player` itself and it is logged each step). */
  movePlayer(pos: Vec3, yaw: number, pitch: number): void {
    const p = this.world.player;
    p.pos = [...pos];
    p.yaw = yaw;
    p.pitch = pitch;
    this.notePlayer();
  }

  /** The player (on foot or at the wheel) ran into these: the rules react, to shared things first. */
  bump(bumps: Bump[]): void {
    if (!bumps.length) return;
    const shared = bumps.filter((b) => !this.world.get(b.id)?.local);
    if (shared.length) {
      this.record({ type: 'bump', bumps: shared.map((b) => ({ ...b })) });
      this.rules.bumps(shared);
    }
    if (shared.length < bumps.length) this.rules.bumps(bumps.filter((b) => this.world.get(b.id)?.local));
  }

  /** A vehicle a player drives moved there (its driving runs on the client for now). */
  vehicle(id: string, pos: Vec3, yaw: number): void {
    const e = this.world.get(id);
    if (!e) return;
    if (!e.local) this.record({ type: 'vehicle', id, pos: [...pos], yaw });
    // its wheels roll by how far it went along the way it faces (backing up turns them back)
    const fig = figureOfEntity(e);
    if (fig) {
      const f = restFacing({ yaw, flip: false }, fig) * DEG;
      turnWheels(this.world, id, fig, (pos[0] - e.pos[0]) * Math.sin(f) + (pos[2] - e.pos[2]) * Math.cos(f), e.scale);
    }
    e.pos = [...pos];
    e.yaw = yaw;
    e.flip = false;
  }

  /** What the player's pad says to the thing they ride (ride.ts): logged when it changes, and each step steers by
   *  it. Quantised, so a held pad logs once. */
  steer(throttle: number, turn: number): void {
    const q = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, v)) * 32) / 32;
    const t = q(throttle, -1, 2), r = q(turn, -1, 1);
    if (t === this.steering.throttle && r === this.steering.turn) return;
    this.record({ type: 'steer', throttle: t, turn: r });
    this.steering = { throttle: t, turn: r };
  }

  /** The rideable thing the player's body is on (a horse, a car, a skateboard), or undefined. */
  get mount(): Entity | undefined {
    return mountOf(this);
  }

  /** Whether the player's walking steers what they ride now (on it, and no command is moving them or it). */
  get steerable(): boolean {
    const m = mountOf(this);
    return !!m && !this.hijacked && !this.scheduler.isClaimed(m.id, 'xz') && !this.scheduler.isClaimed(m.id, 'y');
  }

  /** The ride's speed now (m/s, negative backing up), 0 when not steering one. */
  get rideSpeed(): number {
    return this.rideState?.v ?? 0;
  }

  /** Inside something logged on its own that a replay does again (a click's act): nothing more is logged. */
  private muted = 0;

  /**
   * Steps the player does themselves, set off by a click (logged on its own: a replay's click sets them off the
   * same way): run as a command of theirs, which gives them a body as any does, but not logged.
   */
  private playAsPlayer(steps: Step2[], sid: string): Script {
    this.muted++;
    try {
      const s = this.scheduler.start(sid);
      s.cause = this.causeFor(s.id, { actor: 'player', verb: 'click' });
      s.lang = 2;
      s.streamed = true;
      s.cls = 'thing';
      s.verb = 'command';
      s.t0 = this.time;
      for (const st of steps) this.append(s, st);
      this.seal(s);
      return s;
    } finally {
      this.muted--;
    }
  }

  /** The time of day, changed by hand. */
  setSky(time: TimeOfDay): void {
    this.record({ type: 'sky', time });
    this.world.sky = time;
    this.agenda.skyChanged(time);
    this.emit({ type: 'sky', time });
  }

  /** A run of a goal (agenda.ts): steps like a typed command's, by the actor, not an input (the agenda starts it
   *  at the same tick in a replay). It knows the names the giving command bound. */
  openGoal(sid: string, who: string, cmd: string, names?: Record<string, string[]>): Script {
    const s = this.scheduler.start(sid);
    s.cause = this.causeFor(s.id, { cmd, actor: who, verb: 'goal' });
    s.lang = 2;
    s.streamed = true;
    s.cls = 'thing';
    s.verb = 'goal';
    s.t0 = this.time;
    if (names) {
      const made = new Set<string>();
      for (const [k, ids] of Object.entries(names)) {
        const live = ids.filter((id) => this.world.has(id));
        if (!live.length) continue;
        s.vars.set(k, { k: 'ent', ids: live });
        made.add(k);
      }
      this.streamMade.set(s, made);
    }
    return s;
  }

  /** A mind's intent (shared/mind/system.ts): steps like a typed command's, by the actor, not an input (the minds
   *  decide the same at the same tick in a replay). */
  openMind(sid: string, who: string): Script {
    const s = this.scheduler.start(sid);
    s.cause = this.causeFor(s.id, { actor: who, verb: 'mind' });
    s.lang = 2;
    s.streamed = true;
    s.cls = 'thing';
    s.verb = 'mind';
    s.t0 = this.time;
    return s;
  }

  /** Streaming entry points: open (a typed command gives its text), append steps as they arrive, seal when the
   *  stream ends. Its cause is `cause` (a typed command is the player's), else the chain it was started from, else
   *  its own id. A typed command, or a hand-written script, streams v2 steps (§3.10); `lang` 1 is the player's
   *  driving, whose v1 steps (someone leaping aside) the engine makes itself. */
  open(id?: string, text?: string, cause?: Cause, lang: 1 | 2 = 2, aim?: Vec3 | null): Script {
    const sid = id ?? `cmd_${this.inputSeq + 1}`;
    this.inputSeq++;
    const s = this.scheduler.start(sid);
    s.cause = this.causeFor(s.id, cause);
    if (lang === 2) {
      s.lang = 2;
      s.streamed = true;
      s.cls = 'thing';
      s.verb = 'command';
      s.t0 = this.time;
    }
    // where the player looks as they start it (aim.ts): what it pours, spawns in front or drops into an open
    // container lands there
    if (aim) s.aim = [aim[0], aim[1], aim[2]];
    this.inputs.set(s.id, s);
    this.record({ type: 'open', id: s.id, ...(text !== undefined ? { text } : {}), ...(cause ? { cause: { ...cause } } : {}), ...(lang === 1 ? { lang } : {}), ...(aim ? { aim: [aim[0], aim[1], aim[2]] as Vec3 } : {}) });
    return s;
  }
  /**
   * One step of an open input script, as it arrived. A v2 step is bound as a one-step program whose roles are the
   * world ids it names (§3.10): the refs of things this command spawns, builds or takes off, and the names the step
   * binds itself, are names bound when those steps run, and `player` is the player. `res` is what the server
   * resolved for it (the drawings of the words it spawns, the structures it builds). A step that does not bind is
   * dropped with a coded warning (thrown under ANCHORS_STRICT).
   */
  append(script: Script, step: ResolvedStep | Step2, res?: StepResolutions): void {
    // a step that makes the player do something gives them a body first (logged before the step, so a replay makes
    // the same one), and it names the body where it names them doing it (body.ts)
    let st = step as Step2;
    let hijack = false;
    if (script.lang === 2 && !script.finished) {
      let m = bodyRefs(st, this.world.has(PLAYER_BODY), this.needsBody);
      if (m.acts && !this.world.has(PLAYER_BODY) && this.embody()) m = bodyRefs(st, true, this.needsBody);
      if (this.world.has(PLAYER_BODY)) st = m.step;
      hijack = m.acts && this.world.has(PLAYER_BODY);
    }
    if (this.inputs.get(script.id) === script) this.record({ type: 'step', id: script.id, step: structuredClone(step), ...(res ? { res: structuredClone(res) } : {}) });
    if (script.lang === 1) {
      this.scheduler.append(script, step as ResolvedStep);
      return;
    }
    if (hijack) this.hijacks.add(script.id);
    // a verb that is about going somewhere (getting off, a walk) takes the body there from the start
    if (hijack && st.op === 'call' && TRAVEL_VERBS.has(st.verb)) this.travels.add(script.id);
    const made = (this.streamMade.get(script) ?? new Set<string>()) as Set<string>;
    this.streamMade.set(script, made);
    const roles: Record<string, string> = {};
    const needs: Record<string, object> = {};
    for (const id of streamedRoles(st, made)) {
      if (!this.world.has(id)) continue;
      roles[id] = id;
      needs[id] = {};
    }
    for (const r of madeRefs(st)) made.add(r);
    // a call naming a world id that is not there (the cheese that was eaten) still runs: its actor asks after it
    if (st.op === 'call') for (const v of Object.values(st.roles)) if (/_[0-9]+$/.test(v) && !this.world.has(v) && !made.has(v)) made.add(v);
    const bound = this.withCause(script.cause, () =>
      bindProgram(this, { v: 2, class: 'thing', verb: 'command', roles: needs, steps: [st] }, roles, { streamed: true, names: made, label: `${script.id} step ${script.steps.length + 1}` }),
    );
    if (!bound) return;
    for (const [k, v] of bound.vars) if (!script.vars.has(k)) script.vars.set(k, v);
    for (const b of bound.steps) {
      if (res) eachStep(b, (x) => this.streamRes.set(x, res));
      this.scheduler.append(script, b);
    }
  }
  /**
   * Learn a program the server sent ahead of a `call` that pins it by hash (§4.8): binding happens here, in the
   * receiving engine, so the program must be in its library first. Logged, so a replay learns it at the same tick.
   * Returns its hash; a body that does not parse is not learnt (null, after a BIND_FAILED warning).
   */
  learnProgram(body: Program): string | null {
    let hash: string;
    try {
      hash = this.programs.add(body);
    } catch (err) {
      this.warn('BIND_FAILED', `a program sent for ${(body as { verb?: string })?.verb ?? '?'} does not parse: ${(err as Error).message.slice(0, 200)}`);
      return null;
    }
    this.record({ type: 'program', body: structuredClone(body) });
    return hash;
  }
  /** What the server resolved for a streamed step (or a step inside one), if anything. */
  resolvedFor(step: object): StepResolutions | undefined {
    return this.streamRes.get(step);
  }
  /** Each streamed step's resolutions, by the step objects that run. */
  private readonly streamRes = new WeakMap<object, StepResolutions>();
  /** Each open input script's refs of things it spawns, builds or takes off so far. */
  private readonly streamMade = new WeakMap<Script, ReadonlySet<string>>();
  seal(script: Script): void {
    if (this.inputs.get(script.id) === script) {
      this.record({ type: 'seal', id: script.id });
      this.inputs.delete(script.id);
    }
    this.scheduler.seal(script);
  }
  /** A whole v1 script from outside at once (the player's driving makes someone leap aside): logged like a stream. */
  runInput(steps: ResolvedStep[], id?: string): Script {
    const s = this.open(id, undefined, undefined, 1);
    for (const st of steps) this.append(s, st);
    this.seal(s);
    return s;
  }
  /** A script of the engine's own (not an input, so not logged), with its cause. */
  private startOwn(id?: string, cause?: Cause): Script {
    const s = this.scheduler.start(id);
    s.cause = this.causeFor(s.id, cause);
    return s;
  }

  /** An open input script by id (a replay appends to it). */
  inputScript(id: string): Script | undefined {
    return this.inputs.get(id);
  }

  /** Run a fully known script (the engine's own: acts, rules, idle life; not logged). Its cause is `cause`, else
   *  the chain it was started from, else its own id. */
  run(steps: ResolvedStep[], id?: string, cause?: Cause): Script {
    const s = this.startOwn(id, cause);
    for (const st of steps) this.scheduler.append(s, st);
    this.scheduler.seal(s);
    return s;
  }

  cancelAll(): void {
    this.scheduler.cancelAll();
    this.hijacks.clear();
    this.travels.clear();
    this.occupancy.clear();
    this.emitters.length = 0;
    this.reserved.clear();
    this.actScripts.clear();
    this.actRefs.clear();
    this.involved.clear();
    for (const t of this.world.transient.values()) {
      t.ofs = [0, 0, 0];
      t.sq = 1;
    }
  }

  /** A free id like `base`. Ids fit the role grammar's 64 characters (§3.10): a longer stem is cut to fit. */
  uniqueId(base: string): string {
    const taken = (x: string) => this.world.has(x) || this.reserved.has(x);
    const fit = (stem: string, suffix = '') => stem.slice(0, MAX_ID - suffix.length) + suffix;
    if (!taken(fit(base))) return fit(base);
    const stem = base.replace(/_\d+$/, '');
    for (let n = 2; n < 10000; n++) {
      const cand = fit(stem, `_${n}`);
      if (!taken(cand)) return cand;
    }
    return fit(stem, `_${++this.idSeq}`);
  }

  /** Create and place an entity from a resolved spawn action. Returns null when the world is full. */
  spawn(action: ResolvedSpawn): Entity | null {
    const res = action.res;
    const scale = action.scale ?? 1;
    // an act's spawn uses the id it reserved when it was prepared, so its later steps find it
    const id = this.reserved.delete(action.id) && !this.world.has(action.id) ? action.id : this.uniqueId(action.id);
    const proto = { word: res.word, heightM: res.heightM, scale, sprite: res.sprite };
    const placement = resolvePlace(action.at, this.world, { id, radius: footprintRadius(proto), heightM: res.heightM * scale }, this.rngFor('spawn', id));
    const e: Entity = {
      id,
      word: res.word,
      label: res.placeholder ? action.word : unitLabel(res.word),
      sprite: { ...res.sprite },
      pos: placement.pos,
      flip: false,
      scale,
      heightM: res.heightM,
      tilt: 0,
      state: {},
      effects: [],
      kind: res.kind,
      solid: res.solid,
      massClass: massClassFor(res.kind, res.heightM),
      huge: res.huge,
      createdAt: this.time,
      yaw: Math.round(yawFacing(placement.pos, this.world.player.pos)),
    };
    if (placement.parent) {
      e.parent = placement.parent;
      e.anchor = placement.anchor ?? '@top';
    }
    if (!this.world.add(e)) {
      this.warn('WORLD_FULL', `world is full (${this.world.size})`);
      return null;
    }
    if (e.parent) this.world.orient(e);
    if (action.face) this.faceOnce(e, action.face, true);
    this.emit({ type: 'spawn', id: e.id });
    return e;
  }

  /**
   * "Face the player" (or a thing) from a command. A solid model turns once toward it and then stays that way: it
   * does not keep turning to follow the camera. A flat cutout or picture keeps the target and mirrors toward it.
   */
  faceOnce(e: Entity, face: string, now = false): void {
    if (!isSolidFigure(e)) {
      e.facing = face;
      return;
    }
    delete e.facing;
    const t = face === 'player' || face === 'me' ? this.world.player.pos : this.world.has(face) ? this.world.worldPos(this.world.get(face)!) : null;
    if (!t) return;
    const at = this.world.worldPos(e);
    if (Math.hypot(t[0] - at[0], t[2] - at[2]) < 1e-3) return;
    const heading = (Math.atan2(t[0] - at[0], t[2] - at[2]) * 180) / Math.PI;
    const fig = figureOfEntity(e)!;
    const yaw = fig.view === 'side' ? heading + 90 : heading;
    if (now) {
      e.yaw = yaw;
      e.flip = false;
    } else this.turn(e.id, yaw, false, undefined, `face_${this.nextKey()}`);
  }

  /** Create and place a structure from a resolved build action, facing the player. Null when the world is full. */
  build(action: ResolvedBuild): Entity | null {
    const s = action.structure;
    const id = this.uniqueId(action.id);
    const radius = structureRadius(s);
    let placement = resolvePlace(action.at, this.world, { id, radius, heightM: s.bounds.h }, this.rngFor('build', id));
    if (placement.parent || placement.pos[1] - this.world.ground(placement.pos[0], placement.pos[2]) > 0.05) {
      // structures stand on the ground; "on the house" means next to it
      placement = resolvePlace({ ...action.at, rel: 'near', height: 'ground' }, this.world, { id, radius, heightM: s.bounds.h }, this.rngFor('build', id));
    }
    const pos: Vec3 = [placement.pos[0], 0, placement.pos[2]];
    const yaw = Math.round(yawToward(pos, this.world.player.pos));
    const seated = seatOnTerrain(s, pos, yaw, (x, z) => this.world.ground(x, z));
    pos[1] = seated.base;
    const e = structureEntity(id, action.word, seated.structure, pos, yaw, this.time, action.label);
    if (!this.world.add(e)) {
      this.warn('WORLD_FULL', `world is full (${this.world.size})`);
      return null;
    }
    this.emit({ type: 'spawn', id: e.id });
    return e;
  }

  /**
   * The player takes a thing into their hands: off whatever it was on or in, to ride in front of them until they
   * let go. Whatever they carried before is put down first. False when it is not there, is a structure or local, or
   * is held by someone else (attached at a hand, chest or mouth).
   */
  hold(id: string): boolean {
    const w = this.world;
    const e = w.get(id);
    if (!e || e.hidden || e.local || e.structure || w.player.held === id) return false;
    const p = e.parent ? w.get(e.parent) : undefined;
    if (p && e.anchor?.startsWith('@') && /^(hand|chest|mouth)/.test(e.anchor.slice(1))) return false;
    // not what they sit or ride on: carried before their eyes, it would carry them up with it (fuzz: a stool)
    if (this.carriesBody(id)) return false;
    if (w.player.held) this.release('drop');
    this.record({ type: 'hold', id });
    this.takeIntoHands(id);
    // a thing someone owns: they remember who took it
    this.memory.onTake(e);
    return true;
  }

  /** Into the player's hands, whatever moved it stopping (a hold, or a body handing back what it held). */
  private takeIntoHands(id: string): void {
    const w = this.world;
    for (const s of [...this.scheduler.scripts.values()]) for (const t of s.running) if (t.entity === id && (t.channel === 'xz' || t.channel === 'y')) this.scheduler.cancel(s.id);
    const e = w.get(id);
    // it glides into their hands from where it was (from afar, or from the body's hand)
    if (e) this.heldGlide = { id, from: w.worldPos(e), t0: this.time };
    w.detach(id);
    w.player.held = id;
    this.carry();
    this.emit({ type: 'attach', id, to: 'player' });
  }

  /* ----- the player's body (body.ts) ----- */

  /** The player's body while a command has given them one. */
  get body(): Entity | undefined {
    return this.world.get(PLAYER_BODY);
  }

  /** Whether a command is taking the player's body somewhere now (a walk of their own, getting up): their walking
   *  fights it. Doing something where they stand, sitting or riding is not. */
  get hijacked(): boolean {
    this.pruneHijacks();
    return this.hijacks.size > 0 && this.travelling && this.world.has(PLAYER_BODY);
  }

  /** Whether the player's body stays where they stand (body.ts): it is there, on nothing, and no command is taking
   *  it anywhere. The player walks and looks round as ever, and it goes with them. */
  get rooted(): boolean {
    const b = this.world.get(PLAYER_BODY);
    return !!b && !b.parent && !this.travelling;
  }

  /** Whether `id` is the player's body and no command is taking it anywhere: it does things from where it stands
   *  or sits (a reach points instead of walking up, a `use` turns to its place instead of walking there). */
  bodyRooted(id: string): boolean {
    return id === PLAYER_BODY && this.world.has(PLAYER_BODY) && !this.travelling;
  }

  /** Whether a command that took the body somewhere still runs. */
  private get travelling(): boolean {
    for (const id of this.travels) if (!this.scheduler.scripts.has(id)) this.travels.delete(id);
    return this.travels.size > 0;
  }

  /**
   * Whether a `move` step is the player's body walking up to something it does from where it stands (it is not
   * walked). A move by an offset (a dance step, getting up), off what it sits on, inside a verb that is about
   * going somewhere (TRAVEL_VERBS) or the command's own walk to a place that is not within REACH_M of it, goes:
   * the player goes with it, and the command is one that takes them somewhere.
   */
  private bodyStays(step: Extract<Step2, { op: 'move' }>, script: Script): boolean {
    const b = this.world.get(PLAYER_BODY);
    if (!b) return false;
    const bound = script.lookup(step.id);
    const ids = bound?.k === 'ent' ? bound.ids : [step.id];
    if (!ids.includes(PLAYER_BODY)) return false;
    let goes = !!step.by || !!b.parent;
    for (let s: Script | null = script; s && !goes; s = s.parent) if (s.verb && TRAVEL_VERBS.has(s.verb)) goes = true;
    if (!goes && script.callDepth === 0) {
      // the command's own walk: to something within reach, it is done from here
      const to = step.to as { rel?: string; of?: string } | undefined;
      const of = to?.of ? script.lookup(to.of) : undefined;
      const t = of?.k === 'ent' ? this.world.get(of.ids[0]) : to?.of ? this.world.get(to.of) : undefined;
      const near = !!t && (to?.rel === 'near' || to?.rel === 'at' || to?.rel === 'front') && Math.hypot(this.world.worldPos(t)[0] - b.pos[0], this.world.worldPos(t)[2] - b.pos[2]) <= REACH_M;
      goes = !near;
    }
    if (goes) this.travels.add(script.root.id);
    return !goes;
  }

  /** Whether `id` is free of every command and goal but `except` (a command's id): nothing it started involves it
   *  that still runs. Commands are tracked by the steps that named the thing as what acts (agenda.ts). */
  actorIdle(id: string, except?: string): boolean {
    const set = this.involved.get(id);
    if (!set) return true;
    for (const sid of [...set]) {
      const s = this.scheduler.scripts.get(sid);
      if (!s || s.finished) set.delete(sid);
    }
    if (!set.size) this.involved.delete(id);
    for (const sid of set) if (sid !== except) return false;
    return true;
  }
  /** Who is busy with a command or a goal now, in id order. */
  busyActors(): string[] {
    return [...this.involved.keys()].filter((id) => this.world.has(id) && !this.actorIdle(id)).sort();
  }
  /** The commands and goals (root script ids) each thing is acting in. */
  readonly involved = new Map<string, Set<string>>();

  /** Who plays the player for a program's needs: their body, else a person like the one they would get (the action
   *  buttons ask whether "sit on the chair" would run before there is a body). */
  playerStandIn(): Entity {
    const b = this.world.get(PLAYER_BODY);
    if (b) return b;
    const spec = this.bodySpec;
    if (this.standIn?.word !== spec.word || this.standIn.heightM !== spec.heightM) this.standIn = { word: spec.word, heightM: spec.heightM, e: bodyEntity(spec, [0, 0, 0], 0, 0) };
    return this.standIn.e;
  }
  private standIn: { word: string; heightM: number; e: Entity } | null = null;

  private pruneHijacks(): void {
    for (const id of this.hijacks) if (!this.scheduler.scripts.has(id)) this.hijacks.delete(id);
  }

  /** Whether a verb's role needs a body (anchors, a rig or kinds of part in one of its programs), so the player
   *  playing it gets one. */
  private readonly needsBody = (verb: string, role: string): boolean =>
    this.programs.candidates(verb).some((p) => {
      const n = p.roles[role];
      return !!n && !!(n.anchors?.length || n.rig?.length || n.kinds?.length);
    });

  /**
   * Give the player a body where they stand, facing where they look, with what they carry in its right hand. A
   * step that makes them do something does this itself; a replay does it from the log. False when they have one
   * already, or the world is full.
   */
  embody(spec: BodySpec = this.bodySpec): boolean {
    const w = this.world;
    if (w.has(PLAYER_BODY)) return false;
    this.record({ type: 'embody', word: spec.word, heightM: spec.heightM });
    const p = w.player;
    const b = bodyEntity(spec, p.pos, p.yaw, this.time);
    if (!w.add(b)) {
      this.warn('WORLD_FULL', `world is full (${w.size}): no body for the player`);
      return false;
    }
    this.hijacks.clear();
    this.travels.clear();
    this.emit({ type: 'spawn', id: b.id });
    const held = p.held ? w.get(p.held) : undefined;
    delete p.held;
    const fig = figureOfEntity(b);
    const hand = fig ? anchorsOf(fig).list.find((a) => a.type === 'hand' && a.side === 'r') : undefined;
    if (held && hand && w.attach(held.id, b.id, `@${hand.name}`)) this.emit({ type: 'attach', id: held.id, to: b.id });
    return true;
  }

  /**
   * The player takes their body back: `struggle` fights the command off (what drives the body stops, and they
   * stand where it is); `stand` gets up from where it sits (it stands up, and then they have it back). Logged.
   */
  free(how: FreeHow): boolean {
    const b = this.world.get(PLAYER_BODY);
    if (!b) return false;
    this.record({ type: 'free', how });
    this.pruneHijacks();
    if (how === 'stand' && !this.hijacks.size && b.parent) {
      const prog = this.programs.choose(this, 'stand_up', { self: b.id });
      const s = prog ? this.runProgram(prog, { self: b.id }, { id: `stand_${this.nextKey()}`, cause: { actor: 'player', verb: 'stand_up' } }) : null;
      if (s) {
        this.hijacks.add(s.id);
        this.travels.add(s.id);
        return true;
      }
    }
    for (const id of [...this.hijacks]) this.scheduler.cancel(id);
    for (const ch of ['xz', 'y'] as const) {
      const root = this.scheduler.claimantRoot(b.id, ch);
      if (root) this.scheduler.cancel(root);
    }
    this.world.detach(b.id);
    this.disembody();
    return true;
  }

  /** Each step: a rooted body stands where the player does; one that sits, rides or is taken somewhere takes the
   *  player with it (never turning them: where they look is theirs). Once no command drives it and it sits on
   *  nothing, they have it back. */
  private driveBody(): void {
    const w = this.world;
    const b = w.get(PLAYER_BODY);
    if (!b) {
      this.hijacks.clear();
      return;
    }
    this.pruneHijacks();
    const moved = this.scheduler.isClaimed(b.id, 'xz') || this.scheduler.isClaimed(b.id, 'y');
    if (!this.hijacks.size && !b.parent && !moved) {
      this.disembody();
      return;
    }
    const p = w.player;
    if (this.rooted) {
      b.pos = [p.pos[0], p.pos[1], p.pos[2]];
      return;
    }
    const at = w.worldPos(b);
    p.pos = [at[0], at[1], at[2]];
    this.notedPlayer();
  }

  /** The player has their place back from the body: where it stands (looking where they looked), carrying what its
   *  hands hold (the first by id); it is gone. */
  private disembody(): void {
    const w = this.world;
    const b = w.get(PLAYER_BODY);
    if (!b) return;
    const at = w.worldPos(b);
    const held = w
      .children(b.id)
      .filter((c) => !c.hidden && /^@(hand|chest)/.test(c.anchor ?? ''))
      .sort((x, y) => (x.id < y.id ? -1 : 1))[0];
    if (held) w.detach(held.id);
    this.hijacks.clear();
    this.travels.clear();
    this.removeEntity(b.id);
    const p = w.player;
    p.pos = [at[0], at[1], at[2]];
    if (held) this.takeIntoHands(held.id);
    this.notedPlayer();
  }

  /**
   * The player lets go of what they carry: `drop` puts it down (it falls onto what is under it, or the ground),
   * `place` sets it down on top of `onto`, `throw` sends it flying the way they look (at `onto`, in an arc that
   * gets to its middle in `throwSeconds`), and `eat` eats it (food only, else it is dropped). Returns its id, or null when they carry nothing.
   *
   * `at` is the world point the player looks at (universal rule 19; logged with the input, so a replay aims the
   * same): a thing placed on `onto` stands at that point of its top (kept on the top and clear of what stands there:
   * aim.ts `spotOnTop`); placed with no `onto`, it is put down at the point, on whatever is under it there (a top,
   * the floor), no further off than the player reaches; thrown, it flies to the point.
   */
  release(how: ReleaseHow, onto?: string, at?: Vec3 | null): string | null {
    const w = this.world;
    const id = w.player.held;
    if (!id) return null;
    this.record({ type: 'release', how, ...(onto !== undefined ? { onto } : {}), ...(at ? { at: [at[0], at[1], at[2]] as Vec3 } : {}) });
    // still gliding into their hands: it is there already
    if (this.heldGlide?.id === id) {
      this.heldGlide = null;
      this.carry();
    }
    delete w.player.held;
    const e = w.get(id);
    if (!e) return null;
    if (how === 'eat' && (this.props(e)?.flags ?? []).includes('edible')) {
      // burnt food makes them cough, hot food is hot (sim/appliances.ts)
      this.emit({ type: 'say', text: eatAfter(e)?.line ?? `Mmm, ${e.label || e.word}!`, dur: 1.6 });
      this.removeEntity(id, 'fade');
      return id;
    }
    const p = w.player;
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    let launch: Vec3 = [fx * 0.6, 0.5, fz * 0.6];
    // put on a thing: at the point looked at on its top, else on the middle of it; a thing with no top to take it,
    // it is dropped in front of
    let host = how === 'place' && onto !== undefined ? w.get(onto) : undefined;
    let down: Vec3 | null = null;
    if (how === 'place' && onto === undefined && at) {
      // put down where they look: on what is under the point (a top), else the floor there
      down = clampReach(p, at, REACH_M);
      const under = supportAt(w, down[0], down[2], new Set([id, ...this.descendants(id)]), down[1] + 0.25, e.local);
      host = under.id ? w.get(under.id) : undefined;
      if (host) at = down;
    }
    if (host && host.id !== id) {
      const spot = at ? spotOnTop(w, host, e, at) : null;
      if (w.attach(id, host.id, '@top')) {
        // as an occupant of the top (what a thing that falls onto it becomes): where they look, else its middle
        e.pos = spot ? spot.rel : [0, 0, 0];
        this.emit({ type: 'land', id, on: host.id, height: w.worldPos(e)[1] });
        return id;
      }
    }
    if (down) {
      // on the floor at the point: it comes to rest as a thing that fell there does (clear of what stands there)
      e.pos = [down[0], w.ground(down[0], down[2]) + 0.03, down[2]];
      const s = this.startOwn();
      s.running.push(new FallTask(id, this));
      this.scheduler.seal(s);
      return id;
    }
    const aim = how === 'throw' && onto !== undefined && onto !== id ? w.get(onto) : undefined;
    const point = how === 'throw' && at && Math.hypot(at[0] - p.pos[0], at[2] - p.pos[2]) <= THROW_AIM_M ? at : null;
    if (aim || point) {
      // at the point looked at (on the thing, or wherever the crosshair is), else at the thing's middle
      const q = aim ? w.worldPos(aim) : point!;
      const to: Vec3 = point ? [point[0], point[1] - renderHeight(e) * 0.5, point[2]] : [q[0], q[1] + renderHeight(aim!) * 0.5 - renderHeight(e) * 0.5, q[2]];
      const T = throwSeconds(Math.hypot(q[0] - p.pos[0], q[2] - p.pos[2]));
      launch = [(to[0] - e.pos[0]) / T, (to[1] - e.pos[1]) / T + 0.5 * GRAVITY * T, (to[2] - e.pos[2]) / T];
    } else if (how === 'throw') {
      const flat = 6 * Math.cos(p.pitch);
      launch = [fx * flat, 2.5 + 6 * Math.sin(p.pitch), fz * flat];
    }
    const s = this.startOwn();
    s.running.push(new FallTask(id, this, 0, undefined, launch));
    this.scheduler.seal(s);
    return id;
  }

  /** Keep what the player carries in front of them; let go of it when something else took it (a program attached
   *  it somewhere, or it is gone). */
  private carry(): void {
    const w = this.world;
    const id = w.player.held;
    if (!id) return;
    const e = w.get(id);
    // something else took it: a program attached it somewhere or is moving it (into the toaster, onto a hop)
    if (!e || e.parent || e.hidden || this.scheduler.isClaimed(id, 'xz') || this.scheduler.isClaimed(id, 'y')) {
      delete w.player.held;
      return;
    }
    const p = w.player;
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
    const a = Math.max(CARRY.lo, Math.min(CARRY.hi, p.pitch - CARRY.below));
    const ahead = Math.cos(a) * CARRY.out + footprintRadius(e);
    const mid = CARRY.eye + Math.sin(a) * CARRY.out;
    const to: Vec3 = [p.pos[0] + fx * ahead, p.pos[1] + Math.max(0.2, mid - renderHeight(e) / 2), p.pos[2] + fz * ahead];
    const g = this.heldGlide;
    const k = g && g.id === id ? Math.min(1, (this.time - g.t0) / HOLD_GLIDE_S) : 1;
    if (k >= 1) this.heldGlide = null;
    const m = k * k * (3 - 2 * k);
    e.pos = g && k < 1 ? [g.from[0] + (to[0] - g.from[0]) * m, g.from[1] + (to[1] - g.from[1]) * m, g.from[2] + (to[2] - g.from[2]) * m] : to;
  }

  /** Remove an entity now; anything attached to it falls. */
  removeEntity(id: string, how?: string): void {
    const orphans = this.world.remove(id);
    this.actRefs.delete(id);
    this.occupancy.forget(id);
    if (!orphans.length && !this.world.has(id)) {
      // removed (or never existed)
    }
    this.emit({ type: 'remove', id, how });
    for (const o of orphans) {
      const s = this.startOwn();
      s.running.push(new FallTask(o.id, this));
      this.scheduler.seal(s);
    }
  }

  /** Whether the player's body sits, stands or rides on this thing (or on something on it). */
  carriesBody(id: string): boolean {
    const w = this.world;
    for (let e = w.get(PLAYER_BODY), n = 0; e?.parent && n < 8; e = w.get(e.parent), n++) if (e.parent === id) return true;
    return false;
  }

  descendants(id: string): string[] {
    const out: string[] = [];
    const walk = (pid: string, depth: number) => {
      if (depth > 6) return;
      for (const c of this.world.children(pid)) {
        out.push(c.id);
        walk(c.id, depth + 1);
      }
    };
    walk(id, 0);
    return out;
  }

  /** Saveable snapshot. */
  snapshot(): World {
    return this.world.toWorld();
  }
}

export { WorldModel } from './world';
export type { Script } from './scheduler';
export type { Bump } from './collide';

/** A word's look and size from its code-drawn figure (for things an act spawns): the exact figure key, then the
 *  unit rung ("slice of cheese" is `cheese#slice`), the order the server shares (design §2.7). */
export function resolveFromFigure(word: string): WordResolution | null {
  return resolveFigureWord(word);
}

/**
 * The mover parts an `operate` name reaches on a figure: the whole name ("lever (in)" as the world line shows
 * it, "front door", "the lid"), then each word, last first; a plural stem reaches every part it starts ("gates").
 * 1c's codemod resolved the set's names with this once (design §8.2); v1 acts and typed v1 steps still use it.
 */
export function moversNamed(fig: Figure, part: string): FigPart[] {
  const all = fig.parts.filter((p) => p.mover);
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const match = (want: string) => {
    const stem = want.replace(/s$/, '');
    let f = all.filter((p) => norm(p.name) === want);
    if (!f.length) f = all.filter((p) => norm(p.name).startsWith(stem));
    if (!f.length) f = all.filter((p) => p.mover!.kind === stem || (stem === 'propeller' || stem === 'fan' || stem === 'rotor' || stem === 'engine' || stem === 'motor' ? p.mover!.kind === 'spin' : stem === 'lamp' || stem === 'light' ? p.mover!.kind === 'light' : false));
    if (!f.length && (stem === 'all' || stem === 'it' || stem === 'everything')) f = all;
    return f;
  };
  const clean = part.toLowerCase().replace(/\(.*?\)/g, ' ').replace(/\b(the|a|an)\b/g, ' ').trim();
  const tries = [norm(clean), ...clean.split(/[^a-z0-9]+/).filter((w) => w.length >= 2).reverse()].filter(Boolean);
  for (const want of tries) {
    const found = match(want);
    if (found.length) return found;
  }
  return [];
}
