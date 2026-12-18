/**
 * Characters remember (universal rule 17; design "As built (characters remember)"). Every living thing (a person,
 * a humanoid, an animal; never the player, who is "the player" in others' memories) keeps a running memory of what
 * happened to it and around it: episodes the ENGINE writes from what actually happens, never the LLM, so they are
 * deterministic, saved with the world (`World.memories`), in the digest and the same in a replay.
 *
 * What writes them (all generic, so a new verb or prank is remembered for free):
 *
 *  - `felt`: a `set` step whose state carries the reserved `felt*` keys (the reaction table's steps in
 *    program/mischief.ts put them on every victim's first beat: which prank, by whom, the tag and level; a thrown
 *    thing landing; a slap back). The keys are not stored on the thing: the engine hands them here (tasks.ts).
 *  - `onCall`: every library verb done to someone alive (a call whose role other than `self` names a living thing:
 *    a hug, a handshake, a strike, a thing given, water poured on them), at the moment its body starts.
 *  - `observe`: state changes on the living (`on_fire`, `knocked_out`, `frazzled` from a live slot, a part coming
 *    off), and on a thing someone owns (`state.owner`: broken, charred, soggy, burnt: "my phone got ruined"); the
 *    talk turn's lines (a script whose cause verb is `talk`).
 *  - `onTake` (the player picks up what someone owns) and `sawDeath` (death.ts: those near a death).
 *
 * Each notable episode is also seen by the living within WITNESS_M, weaker (`seen`). Repeats of the same thing by
 * the same one merge ("smacked my ass ×3"); a character keeps at most MEMORY_CAP, forgetting the least important
 * first. Importance and feelings fade with the world's clock (agenda.ts: a minute of clock a second of play; saved),
 * strong ones slowly.
 *
 * Feelings are derived per character × other (`feelingAbout`): an attitude (−1..+1) and flags (grudge, scared,
 * fond), cached until the memory changes or the clock moves on. Minds (local.ts), reactions (mischief.ts), social
 * acts (player-actions.ts, subscript.ts), the world line and the talk prompt read them.
 */
import type { Engine, EngineEvent } from '../engine/index';
import type { Entity } from '../types';
import type { Cause } from '../engine/codes';
import { PLAYER_BODY } from '../engine/body';
import { DIRECT_MISCHIEF, MISCHIEF, pronounOf, type ReactionTag } from '../program/mischief';

/** One thing a character remembers. */
export interface Episode {
  /** When it first and last happened: the world's clock (minutes; one a second of play). */
  t: number;
  last: number;
  /** What happened: a prank's id ("butt_smack"), a verb ("hug"), or one of ACTS ("burned"). */
  kind: string;
  /** Who did it: "player" or an id. None when nobody did (caught fire from the sofa). */
  who?: string;
  /** What with or what to: the item's id, or for one seen, the victim's. */
  what?: string;
  /** How it felt, −1 (awful) to +1 (lovely), and how strongly, 0..1. */
  v: number;
  i: number;
  /** It happened to someone else, and this one saw it. */
  seen?: true;
  /** This one did it (to `who`). */
  did?: true;
  /** How many times. */
  n: number;
  /** Noticed from a state change (on fire, knocked out), not told by the act that did it. */
  g?: true;
  /** The memory in words, as this one would say it ("the player smacked my ass"). */
  text: string;
}

/** What a character feels about someone, from its memories of them. */
export interface Feeling {
  /** −1 hates, +1 loves; 0 nothing much. */
  attitude: number;
  /** Holds it against them (attitude under GRUDGE). */
  grudge: boolean;
  /** They did something frightening to it lately (set it on fire, knocked it out, killed someone in front of it). */
  scared: boolean;
  /** Likes them (attitude over FOND). */
  fond: boolean;
  /** The memory of them that weighs most now. */
  top?: Episode;
}

export const MEMORY_CAP = 40;
/** Those within this of something notable see it. */
export const WITNESS_M = 6;
export const GRUDGE = -0.35;
export const FOND = 0.35;
/** A memory's importance halves over this many clock minutes (seconds of play), plus more the stronger it is. */
const HALF_BASE = 120;
const HALF_STRONG = 900;
/** Fear of someone halves this fast. */
const FEAR_HALF = 150;
/** An episode whose doer is the same and arrives this soon after another is the same moment (a burn's on_fire after
 *  the prank that lit it): it strengthens that one instead of adding a line. */
const SAME_MOMENT = 3;

const LIVING = new Set(['human', 'humanoid', 'animal']);
const PEOPLE = new Set(['human', 'humanoid']);

/** How each reaction tag feels. */
const TAG_V: Record<ReactionTag, number> = { disgust: -0.5, fear: -0.6, pain: -0.8, annoyed: -0.4, embarrassed: -0.5, gross_wet: -0.5, robbed: -0.6, startled: -0.3, sad: -0.5, bored: -0.1, offended: -0.7, delight: 0.4 };
const LEVEL_I = [0.5, 0.75, 1];

/** Text tokens: {who} the doer, {I} / {me} / {my} the one it happened to, {item} what with. */
interface Act {
  v: number;
  i: number;
  text: string;
  /** When nobody did it. */
  anon?: string;
  /** Frightening: the one it happened to is scared of whoever did it, for a while. */
  scary?: true;
}

/** What the engine itself notices (state changes, deaths, things taken), and a few acts with words of their own. */
export const ACTS: Record<string, Act> = {
  burned: { v: -1, i: 1, text: '{who} set {me} on fire', anon: '{I} caught fire', scary: true },
  knocked_out: { v: -0.8, i: 0.9, text: '{who} knocked {me} out', anon: '{I} got knocked out', scary: true },
  lost_part: { v: -1, i: 1, text: '{who} took {my} {item} off', anon: '{my} {item} came off', scary: true },
  zapped: { v: -0.4, i: 0.6, text: '{who} zapped {me}', anon: '{I} got zapped' },
  thrown_at: { v: -0.5, i: 0.6, text: '{who} threw the {item} at {me}' },
  took: { v: -0.3, i: 0.5, text: '{who} took {my} {item}' },
  ruined: { v: -0.6, i: 0.7, text: '{who} ruined {my} {item}', anon: '{my} {item} got ruined' },
  talked: { v: 0.08, i: 0.3, text: '{who} talked with {me}' },
  saw_death: { v: -0.7, i: 0.9, text: '{who} killed the {item}', anon: '{I} saw the {item} die', scary: true },
  saw_fire: { v: -0.3, i: 0.5, text: '{who} set the {item} on fire', anon: '{I} saw the {item} catch fire' },
  slapped: { v: -0.6, i: 0.7, text: '{who} slapped {me}' },
  shoved: { v: -0.5, i: 0.6, text: '{who} shoved {me}' },
  payback: { v: 0.4, i: 1, text: '{I} got {who} back' },
  slapped_back: { v: 0.15, i: 0.8, text: '{I} slapped {who} back' },
  shoved_back: { v: 0.15, i: 0.8, text: '{I} shoved {who} back' },
  laughed_off: { v: -0.05, i: 0.3, text: '{who} pranked {me}, but it was funny' },
  refused: { v: -0.05, i: 0.3, text: '{I} refused {who}' },
  // shut in something (engine/contain.ts), and what the thing it was shut in did to it (sim/appliances.ts)
  shut_in: { v: -0.7, i: 0.8, text: '{who} shut {me} in the {item}', anon: '{I} got shut in the {item}', scary: true },
  microwaved: { v: -1, i: 1, text: '{who} microwaved {me}', anon: '{I} got cooked in the {item}', scary: true },
  chilled: { v: -0.6, i: 0.7, text: '{who} locked {me} in the cold {item}', anon: '{I} got stuck in the cold {item}' },
};

/** Library verbs done to someone (a role other than self naming them), as they feel it. Others are neutral. */
export const VERB_ACTS: Record<string, Act> = {
  hug: { v: 0.6, i: 0.5, text: '{who} hugged {me}' },
  handshake: { v: 0.4, i: 0.4, text: '{who} shook hands with {me}' },
  high_five: { v: 0.4, i: 0.4, text: '{who} high-fived {me}' },
  give: { v: 0.5, i: 0.5, text: '{who} gave {me} the {item}' },
  fetch: { v: 0.4, i: 0.4, text: '{who} brought {me} the {item}' },
  feed: { v: 0.6, i: 0.5, text: '{who} fed {me}' },
  pet: { v: 0.5, i: 0.4, text: '{who} petted {me}' },
  strike: { v: -0.8, i: 0.8, text: '{who} hit {me}', scary: true },
  throw: { v: -0.5, i: 0.6, text: '{who} threw the {item} at {me}' },
  pour: { v: -0.5, i: 0.5, text: '{who} poured water on {me}' },
  extinguish: { v: 0.3, i: 0.5, text: '{who} put {me} out' },
  push: { v: -0.4, i: 0.5, text: '{who} pushed {me}' },
  slap_back: { v: -0.6, i: 0.7, text: '{who} slapped {me}' },
  ignite: { v: -1, i: 1, text: '{who} set {me} on fire', scary: true },
  whirl: { v: -0.6, i: 0.7, text: '{who} swung {me} round by the tail' },
  photograph: { v: 0.1, i: 0.3, text: '{who} took {my} picture' },
  ride: { v: 0, i: 0.3, text: '{who} rode {me}' },
  pick_up: { v: 0, i: 0.25, text: '{who} picked {me} up' },
  carry: { v: 0, i: 0.25, text: '{who} carried {me}' },
  drop: { v: -0.3, i: 0.4, text: '{who} dropped {me}' },
  put_down: { v: 0, i: 0.2, text: '{who} put {me} down' },
};
/** Verbs that name someone without doing anything to them, and the reactions (the one reacting is self). */
const NOT_DONE_TO = new Set(['walk', 'run', 'look', 'look_at', 'face', 'follow', 'sit', 'mount', 'dismount', 'stand_up', 'gag', 'cower', 'hands_up', 'avoid', 'recoil']);
/** Two-person acts someone angry at the other will not do with them unasked (player-actions.ts refuses them;
 *  typed, they grumble and do it). */
export const SOCIAL_VERBS: ReadonlySet<string> = new Set(['handshake', 'hug', 'high_five', 'pet', 'feed']);
/** The prank verbs (their reaction steps remember them), made on first use (mischief.ts may still be loading). */
let prankVerbs: Set<string> | null = null;
const isPrank = (verb: string) => (prankVerbs ??= new Set(DIRECT_MISCHIEF.map((d) => d.verb))).has(verb);

const IRREGULAR: Record<string, string> = {
  give: 'gave', blow: 'blew', show: 'showed', throw: 'threw', swear: 'swore', spit: 'spat', set: 'set', put: 'put', hit: 'hit', make: 'made', take: 'took', tell: 'told', feed: 'fed', shoot: 'shot', fling: 'flung', stick: 'stuck', get: 'got', read: 'read', draw: 'drew', hold: 'held', bring: 'brought', sing: 'sang', wake: 'woke', do: 'did', have: 'had', shine: 'shone', ride: 'rode', eat: 'ate', drink: 'drank', catch: 'caught', steal: 'stole', run: 'ran', sit: 'sat', break: 'broke', freeze: 'froze', light: 'lit', bite: 'bit', cut: 'cut', win: 'won', swing: 'swung', sweep: 'swept', send: 'sent', leave: 'left', lead: 'led', keep: 'kept', see: 'saw', go: 'went', say: 'said', pay: 'paid', lay: 'laid', buy: 'bought', fight: 'fought', teach: 'taught', wear: 'wore', tear: 'tore', shake: 'shook', write: 'wrote', fly: 'flew',
};
/** One-syllable verbs that double their last letter (beg, lob, flip...). */
const DOUBLES = /^[^aeiou]*[aeiou][bdgklmnprt]$/;

/** A verb's past tense ("smack" smacked, "give" gave, "fake-sneeze" fake-sneezed). */
export function pastTense(word: string): string {
  const w = word.toLowerCase();
  if (w.includes('-')) {
    const i = w.lastIndexOf('-');
    return `${w.slice(0, i + 1)}${pastTense(w.slice(i + 1))}`;
  }
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (w.endsWith('e')) return `${w}d`;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ied`;
  if (DOUBLES.test(w) && !/[wxy]$/.test(w)) return `${w}${w.slice(-1)}ed`;
  return `${w}ed`;
}

/** A button's label ("Smack {their} ass", "Set {target}'s hair on fire") as a memory: "{who} smacked {my} ass". */
export function labelMemory(label: string): string {
  let s = label.trim();
  // "Prank call {target}": the two words are the verb
  s = s.replace(/^prank call\b/i, 'prank-call');
  const sp = s.indexOf(' ');
  const verb = sp < 0 ? s : s.slice(0, sp);
  let rest = sp < 0 ? '' : s.slice(sp + 1);
  rest = rest
    .replace(/\{target\}(\u2019|')s/g, '{my}')
    .replace(/\{target\}/g, '{me}')
    .replace(/\{their\}/g, '{my}')
    .replace(/\byour\b/g, 'their');
  return `{who} ${pastTense(verb)}${rest ? ` ${rest}` : ''}`;
}

/** The act a felt key names: a prank (direct or an item's), one of ACTS, a verb's, else a plain one. */
function actOf(kind: string, victim: Entity | undefined): { text: string; v?: number; i?: number; scary?: true; anon?: string } {
  const a = ACTS[kind] ?? VERB_ACTS[kind];
  if (a) return a;
  const d = DIRECT_MISCHIEF.find((x) => x.id === kind);
  if (d) return { text: labelMemory(d.label), v: TAG_V[d.react.tag], i: LEVEL_I[d.react.level - 1] };
  const m = MISCHIEF.find((x) => x.id === kind);
  if (m) {
    const cls = victim && PEOPLE.has(victim.kind) ? 'person' : victim?.kind === 'animal' ? 'creature' : undefined;
    const label = (cls ? m.labels?.[cls] : undefined) ?? m.label;
    return { text: labelMemory(label), v: TAG_V[m.react.tag], i: LEVEL_I[m.react.level - 1], ...(m.ignite ? { scary: true as const } : {}) };
  }
  return { text: `{who} ${pastTense(kind.split('_')[0])} {me}` };
}

/** What a thing is called in a memory: "the player", "the woman", or its own name. */
export function whoName(engine: Engine, id: string | undefined): string {
  if (!id || id === 'player' || id === PLAYER_BODY) return 'the player';
  const e = engine.world.get(id);
  if (!e) return `the ${id.replace(/_[0-9]+$/, '').replace(/_/g, ' ')}`;
  const l = (e.label || e.word).trim();
  return l.toLowerCase() === e.word.toLowerCase() ? `the ${l.toLowerCase()}` : l;
}

/** Fills a memory's tokens: for the one it happened to (I, me, my), or for one who saw it (the woman, her...). */
function render(engine: Engine, tpl: string, who: string | undefined, item: string | undefined, victim: Entity | null): string {
  const name = victim ? whoName(engine, victim.id) : '';
  const out = tpl
    .replace(/\{who\}/g, who ? whoName(engine, who) : 'someone')
    .replace(/\{I\}/g, victim ? name : 'I')
    .replace(/\{me\}/g, victim ? name : 'me')
    .replace(/\{my\}/g, victim ? `${name}\u2019s` : 'my')
    .replace(/\{item\}/g, item ?? 'thing');
  return out.slice(0, 140);
}

/** What `id` is called as the thing in a memory ("smart phone", "head"). */
function itemName(engine: Engine, id: string | undefined): string | undefined {
  if (!id) return undefined;
  const e = engine.world.get(id);
  if (!e) return id.replace(/_[0-9]+$/, '').replace(/_/g, ' ');
  const l = (e.label || e.word).trim();
  return l.toLowerCase() === e.word.toLowerCase() ? l.toLowerCase() : l;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** How much an episode weighs now, 0..: its strength, faded by its age. */
export function importance(ep: Episode, now: number): number {
  const strength = Math.abs(ep.v) * ep.i * (1 + 0.5 * Math.log(ep.n)) * (ep.seen ? 0.6 : 1);
  const half = (HALF_BASE + HALF_STRONG * Math.abs(ep.v) * ep.i) * (1 + 0.5 * (ep.n - 1));
  return strength * 0.5 ** (Math.max(0, now - ep.last) / half) + 0.01 * ep.i;
}

/** How it reads in a list: the text, and how many times. */
export function episodeText(ep: Episode): string {
  return ep.n > 1 ? `${ep.text} \u00d7${ep.n}` : ep.text;
}

/** Whether a thing keeps memories: alive (a person, a humanoid, an animal), not the player's body, not a local. */
export function remembers(e: Entity | undefined | null): boolean {
  return !!e && LIVING.has(e.kind) && e.id !== PLAYER_BODY && !e.local && e.state.dead !== true;
}

export interface Record_ {
  kind: string;
  who?: string;
  what?: string;
  v: number;
  i: number;
  text: string;
  seen?: true;
  did?: true;
  g?: true;
}

export class Memory {
  private readonly cache = new Map<string, { at: number; rev: number; loads: number; feel: Map<string, Feeling> }>();
  private readonly revs = new Map<string, number>();
  /** The player's last line in each talk turn (by command), for the answer's memory. */
  private readonly talkLines = new Map<string, string>();

  constructor(private readonly engine: Engine) {}

  private get now(): number {
    return this.engine.world.clock;
  }

  /** What `id` remembers, oldest first (empty for a thing that keeps none). */
  memoryOf(id: string): readonly Episode[] {
    return this.engine.world.memories.get(id) ?? [];
  }

  /** How many times `who` did `kind` to `id` (not seen: done to it). */
  times(id: string, who: string, kind: string): number {
    const w = norm(who);
    return this.memoryOf(id).find((e) => e.kind === kind && e.who === w && !e.seen && !e.did)?.n ?? 0;
  }

  /** Writes an episode into `id`'s memory: a repeat merges, the least important goes past the cap. */
  record(id: string, r: Record_): Episode | null {
    const w = this.engine.world;
    const e = w.get(id);
    if (!e || !remembers(e)) return null;
    const who = r.who ? norm(r.who) : undefined;
    if (who === id) return null;
    const now = r1(this.now);
    let list = w.memories.get(id);
    if (!list) w.memories.set(id, (list = []));
    const same = list.find((x) => x.kind === r.kind && x.who === who && x.what === r.what && !!x.seen === !!r.seen && !!x.did === !!r.did);
    this.revs.set(id, (this.revs.get(id) ?? 0) + 1);
    if (same) {
      // the same moment (one act seen through two of its steps) counts once
      if (now - same.last >= SAME_MOMENT) same.n++;
      same.last = now;
      same.i = r3(Math.max(same.i, r.i));
      if (Math.abs(r.v) > Math.abs(same.v)) same.v = r3(r.v);
      same.text = r.text;
      return same;
    }
    const ep: Episode = { t: now, last: now, kind: r.kind, ...(who ? { who } : {}), ...(r.what ? { what: r.what } : {}), v: r3(r.v), i: r3(r.i), ...(r.seen ? { seen: true as const } : {}), ...(r.did ? { did: true as const } : {}), ...(r.g ? { g: true as const } : {}), n: 1, text: r.text };
    list.push(ep);
    while (list.length > MEMORY_CAP) {
      let k = 0;
      let lo = Infinity;
      list.forEach((x, j) => {
        const m = importance(x, now);
        if (m < lo - 1e-9) {
          lo = m;
          k = j;
        }
      });
      list.splice(k, 1);
    }
    return ep;
  }

  /** `id` had `kind` done to it by `who` (with `item`): recorded, and those near see it (weaker). A generic one (a
   *  state change) arriving at the same moment as a specific one by the same doer strengthens it instead. */
  happened(victim: Entity, kind: string, who: string | undefined, opts: { item?: string; v?: number; i?: number; generic?: boolean; witnesses?: boolean } = {}): Episode | null {
    if (!remembers(victim)) return null;
    const w = who ? norm(who) : undefined;
    const act = actOf(kind, victim);
    const v = opts.v ?? act.v ?? -0.5;
    const i = opts.i ?? act.i ?? 0.6;
    if (opts.generic) {
      const now = this.now;
      const near = this.memoryOf(victim.id).find((x) => x.who === w && !x.seen && !x.did && !x.g && now - x.last < SAME_MOMENT && x.kind !== kind);
      if (near) {
        near.i = r3(Math.max(near.i, i));
        if (Math.abs(v) > Math.abs(near.v)) near.v = r3(v);
        this.revs.set(victim.id, (this.revs.get(victim.id) ?? 0) + 1);
        return near;
      }
    }
    const item = itemName(this.engine, opts.item);
    const tpl = w ? act.text : (act.anon ?? act.text);
    const ep = this.record(victim.id, { kind, ...(w ? { who: w } : {}), ...(opts.item ? { what: opts.item } : {}), v, i, ...(opts.generic ? { g: true as const } : {}), text: render(this.engine, tpl, w, item, null) });
    if (ep && opts.witnesses !== false && Math.abs(v) * i >= 0.2) this.witness(victim, kind, w, tpl, item, v, i);
    return ep;
  }

  /** Those near `victim` (alive, not it, not who did it) remember seeing it, weaker; who did it, that they did. */
  private witness(victim: Entity, kind: string, who: string | undefined, tpl: string, item: string | undefined, v: number, i: number): void {
    const w = this.engine.world;
    const at = w.worldPos(victim);
    const list = [...w.entities.values()].filter((x) => x.id !== victim.id && remembers(x) && !x.hidden).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const x of list) {
      const p = w.worldPos(x);
      if (Math.hypot(p[0] - at[0], p[2] - at[2]) > WITNESS_M) continue;
      if (x.id === who) {
        // the doer remembers doing it
        if (tpl.startsWith('{who} ')) this.record(x.id, { kind, who: victim.id, v: 0, i: i * 0.6, did: true, text: `I ${render(this.engine, tpl.slice(6), undefined, item, victim)}`.slice(0, 140) });
        continue;
      }
      this.record(x.id, { kind, ...(who ? { who } : {}), what: victim.id, v: v * 0.4, i: i * 0.6, seen: true, text: render(this.engine, tpl, who, item, victim) });
    }
  }

  /** The reserved `felt*` keys of a `set` step (the reaction table's), done to `e`. */
  felt(e: Entity, state: Record<string, unknown>): void {
    const kind = typeof state.felt === 'string' ? state.felt : null;
    if (!kind) return;
    const by = typeof state.felt_by === 'string' ? state.felt_by : this.whoOf(this.engine.cause(), e.id);
    const item = typeof state.felt_with === 'string' ? state.felt_with : undefined;
    if (state.felt_did === true) {
      // e did it to `by`: a slap back, a payback
      const act = ACTS[kind] ?? ACTS.payback;
      this.record(e.id, { kind, ...(by ? { who: by } : {}), v: act.v, i: act.i, did: true, text: render(this.engine, act.text, by, itemName(this.engine, item), null) });
      return;
    }
    const tag = typeof state.felt_tag === 'string' ? (state.felt_tag as ReactionTag) : undefined;
    const lv = typeof state.felt_lv === 'number' ? Math.min(3, Math.max(1, Math.round(state.felt_lv))) : undefined;
    const opts: { item?: string; v?: number; i?: number } = item ? { item } : {};
    if (tag && TAG_V[tag] !== undefined) opts.v = TAG_V[tag];
    if (lv) opts.i = LEVEL_I[lv - 1];
    // a pal's prank laughed off
    if (state.felt_fond === true) {
      opts.v = -0.05;
      opts.i = 0.3;
    }
    this.happened(e, kind, by, opts);
  }

  /** Who a cause names as doing it to `victim`: its actor (the player's body is the player), else a command's
   *  player; nobody for the world's own doings (the kernel, a mind, idle life). */
  whoOf(cause: Cause, victim: string): string | undefined {
    const a = cause.actor;
    if (a && a !== victim) {
      if (a === 'player' || a === PLAYER_BODY) return 'player';
      const x = this.engine.world.get(a);
      if (x && LIVING.has(x.kind)) return a;
    }
    const cmd = cause.cmd ?? '';
    if (/^(cmd_|talk)/.test(cmd) && (a === 'player' || !a)) return 'player';
    return undefined;
  }

  /** The engine's events: state changes on the living and on what they own, and talk turns. */
  observe(ev: EngineEvent): void {
    if (ev.type === 'say') return this.onSay(ev);
    if (ev.type !== 'stateChange') return;
    const e = this.engine.world.get(ev.id);
    if (!e) return;
    const on = ev.value === true;
    if (remembers(e)) {
      if (!on) return;
      const who = this.whoOf(ev.cause, e.id);
      if (ev.key === 'on_fire') this.happened(e, 'burned', who, { generic: true });
      else if (ev.key === 'knocked_out') this.happened(e, 'knocked_out', who, { generic: true });
      else if (ev.key === 'frazzled') this.happened(e, 'zapped', who, { generic: true });
      else if (ev.key.startsWith('off_') && e.state.dead !== true) {
        const ep = this.happened(e, 'lost_part', who);
        if (ep?.kind === 'lost_part') ep.text = ep.text.replace(/\bthing\b/, partWord(ev.key.slice(4)));
      }
      return;
    }
    if (on && ev.key === 'on_fire' && !e.local && !e.hidden) this.sawFire(e, ev.cause);
    // a thing someone owns, ruined
    const owner = typeof e.state.owner === 'string' ? this.engine.world.get(e.state.owner) : undefined;
    if (on && owner && remembers(owner) && /^(broken|charred|soggy|burnt|burnt_out)$/.test(ev.key)) {
      const took = this.memoryOf(owner.id).filter((x) => x.kind === 'took' && x.what === e.id && x.who).sort((a, b) => b.last - a.last)[0]?.who;
      this.happened(owner, 'ruined', this.whoOf(ev.cause, owner.id) ?? took, { item: e.id, witnesses: false });
    }
  }

  /** A thing near the living caught fire: they saw it. */
  private sawFire(thing: Entity, cause: Cause): void {
    const w = this.engine.world;
    const at = w.worldPos(thing);
    const who = this.whoOf(cause, thing.id);
    const item = itemName(this.engine, thing.id);
    for (const x of [...w.entities.values()].filter((y) => remembers(y) && !y.hidden).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      const p = w.worldPos(x);
      if (Math.hypot(p[0] - at[0], p[2] - at[2]) > WITNESS_M) continue;
      const act = ACTS.saw_fire;
      this.record(x.id, { kind: 'saw_fire', ...(who ? { who } : {}), what: thing.id, v: act.v, i: act.i, seen: true, text: render(this.engine, who ? act.text : act.anon!, who, item, null) });
    }
  }

  /** Those near `dead` saw it die (death.ts); whoever did it is feared for a while. */
  sawDeath(dead: Entity, killer: string | undefined, near: readonly Entity[]): void {
    const item = itemName(this.engine, dead.id);
    const act = ACTS.saw_death;
    for (const x of [...near].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      if (!remembers(x) || x.id === dead.id) continue;
      if (killer && norm(killer) === x.id) {
        this.record(x.id, { kind: 'saw_death', who: dead.id, v: 0, i: 0.8, did: true, text: `I killed the ${item}` });
        continue;
      }
      this.record(x.id, { kind: 'saw_death', ...(killer ? { who: norm(killer) } : {}), what: dead.id, v: act.v, i: act.i, seen: true, text: render(this.engine, killer ? act.text : act.anon!, killer, item, null) });
    }
  }

  /** The player took a thing someone owns. */
  onTake(thing: Entity): void {
    const owner = typeof thing.state.owner === 'string' ? this.engine.world.get(thing.state.owner) : undefined;
    if (owner && remembers(owner)) this.happened(owner, 'took', 'player', { item: thing.id, witnesses: false });
  }

  /** A library verb's body starts: whoever alive it is done to remembers it (with what), and the doer that they did
   *  it. Pranks (their reaction steps remember) and reactions are left to their own steps. */
  onCall(verb: string, ids: Readonly<Record<string, string>>): void {
    if (NOT_DONE_TO.has(verb) || isPrank(verb)) return;
    const w = this.engine.world;
    const self = ids.self;
    const living = (id: string | undefined) => (id ? w.get(id) : undefined);
    const roles = Object.keys(ids).filter((r) => r !== 'self').sort();
    const item = roles.map((r) => ids[r]).find((id) => id !== self && !LIVING.has(w.get(id)?.kind ?? 'object') && id !== 'player');
    const act = VERB_ACTS[verb];
    for (const r of roles) {
      const v = living(ids[r]);
      if (!v || v.id === self || !remembers(v)) continue;
      this.happened(v, verb, self, { ...(item ? { item } : {}), ...(act ? {} : { v: 0, i: 0.25 }) });
    }
  }

  /** A talk turn's lines (the client's talk script, cause verb `talk`): the player's, then the character's answer. */
  private onSay(ev: Extract<EngineEvent, { type: 'say' }>): void {
    if (ev.cause.verb !== 'talk') return;
    const cmd = ev.cause.cmd ?? '';
    if (ev.id === 'player' || !ev.id) {
      this.talkLines.set(cmd, ev.text);
      if (this.talkLines.size > 32) this.talkLines.delete(this.talkLines.keys().next().value as string);
      return;
    }
    const e = this.engine.world.get(ev.id);
    if (!e || !remembers(e)) return;
    const said = this.talkLines.get(cmd);
    const text = `the player talked with me${said ? ` ("${said.slice(0, 60)}")` : ''}`;
    this.record(e.id, { kind: 'talked', who: 'player', v: ACTS.talked.v, i: ACTS.talked.i, text });
  }

  /** What `id` feels about everyone it remembers (cached until its memory changes or the clock moves on). */
  feelings(id: string): ReadonlyMap<string, Feeling> {
    const now = this.now;
    const rev = this.revs.get(id) ?? 0;
    const loads = this.engine.world.loads;
    const c = this.cache.get(id);
    if (c && c.rev === rev && c.loads === loads && now - c.at < 2) return c.feel;
    const sum = new Map<string, { att: number; scared: boolean; top?: Episode; topW: number }>();
    for (const ep of this.memoryOf(id)) {
      if (!ep.who) continue;
      const s = sum.get(ep.who) ?? { att: 0, scared: false, topW: -1 };
      const half = (HALF_BASE + HALF_STRONG * Math.abs(ep.v) * ep.i) * (1 + 0.5 * (ep.n - 1));
      const age = Math.max(0, now - ep.last);
      const fade = 0.5 ** (age / half);
      s.att += ep.v * ep.i * fade * (ep.seen ? 0.6 : 1) * (1 + 0.35 * (ep.n - 1));
      const act = ACTS[ep.kind] ?? VERB_ACTS[ep.kind] ?? (MISCHIEF.find((m) => m.id === ep.kind)?.ignite ? { scary: true } : undefined);
      if (act?.scary && !ep.did && ep.v < 0 && 0.5 ** (age / FEAR_HALF) > 0.4) s.scared = true;
      const wgt = importance(ep, now);
      if (!ep.did && wgt > s.topW) {
        s.top = ep;
        s.topW = wgt;
      }
      sum.set(ep.who, s);
    }
    const feel = new Map<string, Feeling>();
    for (const [who, s] of [...sum].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const attitude = r3(Math.tanh(s.att * 1.2));
      feel.set(who, { attitude, grudge: attitude < GRUDGE, scared: s.scared, fond: attitude > FOND, ...(s.top ? { top: s.top } : {}) });
    }
    this.cache.set(id, { at: now, rev, loads, feel });
    return feel;
  }

  /** What `id` feels about `other` ("player" or an id). */
  feelingAbout(id: string, other: string): Feeling {
    return this.feelings(id).get(norm(other)) ?? { attitude: 0, grudge: false, scared: false, fond: false };
  }

  /** Its most important memories now, at most `max`, most important first. */
  top(id: string, max = 8): Episode[] {
    const now = this.now;
    return [...this.memoryOf(id)].sort((a, b) => importance(b, now) - importance(a, now) || b.last - a.last).slice(0, max);
  }

  /** The talk prompt's lines: its top memories, each with how long ago. */
  summary(id: string, max = 8): string[] {
    const now = this.now;
    return this.top(id, max).map((ep) => {
      const age = now - ep.last;
      const ago = age < 60 ? 'just now' : age < 3600 ? `${Math.round(age / 60)} min ago` : 'a while ago';
      return `${episodeText(ep)} (${ago})`.slice(0, 120);
    });
  }

  /** How it feels about someone, in a word or two, or null when nothing much. */
  static feelWord(f: Feeling): string | null {
    if (f.scared) return 'scared of';
    if (f.grudge) return 'angry at';
    if (f.fond) return 'fond of';
    if (f.attitude < -0.15) return 'annoyed with';
    return null;
  }

  /** The world line's mood: "angry at player (smacked her ass ×2)", at most two who it feels most about. */
  mood(id: string): string | null {
    const e = this.engine.world.get(id);
    if (!e || !remembers(e)) return null;
    const list = [...this.feelings(id)].filter(([, f]) => Memory.feelWord(f)).sort((a, b) => Math.abs(b[1].attitude) - Math.abs(a[1].attitude) || (a[0] < b[0] ? -1 : 1)).slice(0, 2);
    if (!list.length) return null;
    const pr = PEOPLE.has(e.kind) ? pronounOf(e) : 'their';
    const me = pr === 'her' ? 'her' : pr === 'his' ? 'him' : 'them';
    const subj = pr === 'her' ? 'she' : pr === 'his' ? 'he' : 'they';
    const third = (t: string) =>
      t
        .replace(/\bmy\b/g, pr)
        .replace(/\bme\b/g, me)
        .replace(/^I\b/, subj);
    return list
      .map(([who, f]) => {
        const top = f.top;
        const what = top ? third(episodeText(top).replace(new RegExp(`^${escapeRe(whoName(this.engine, who))}\\s+`), '')) : '';
        return `${Memory.feelWord(f)} ${who}${what ? ` (${what})` : ''}`;
      })
      .join('; ')
      .slice(0, 160);
  }
}

/** A part's name in words ("upper_arm:l" upper arm). */
const partWord = (p: string) => p.replace(/[:_]+[lr]?$/, '').replace(/[:_]/g, ' ').replace(/\d+$/, '').trim() || 'part';
/** The world line's memory fields for a thing (client compactWorld): its mood, and for the one the player talks to
 *  or looks at (`target`), what it remembers most. Empty for a thing that keeps none. */
export function memoryFields(engine: Engine, e: Entity, target?: string): { mood?: string; remembers?: string[] } {
  if (!remembers(e)) return {};
  const mood = engine.memory.mood(e.id);
  const list = e.id === target ? engine.memory.summary(e.id, 8) : [];
  return { ...(mood ? { mood } : {}), ...(list.length ? { remembers: list } : {}) };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (who: string) => (who === PLAYER_BODY ? 'player' : who);

/** The reserved keys of a `set` step's state that are memories, not state (tasks.ts hands them to `felt`). */
export const isFeltKey = (k: string): boolean => k === 'felt' || k.startsWith('felt_');
