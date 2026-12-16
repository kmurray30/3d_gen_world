/**
 * A thing's props (design §2.1, §2.2): the memoised merge of the rules (infer.ts) < the LLM batch
 * (props.gen.json, the MVP set) < hand edits (props.overrides.json, which win). A batch entry replaces the rules'
 * material, flags, emits and becomes; the size class always comes from the figure's shape; a batch's or hand mass
 * is kept, else the default mass is worked out from the merged material and flags. A unit (`cheese#slice`) has its owner's props with its own size class and mass; a harness variant
 * (`toaster~mirror`) has its word's. Structures have props from their parts' materials (thingProps,
 * structure/anchors.ts).
 *
 * Importing this module feeds props to the anchors (setTraitSource): a sittable thing's top is a seat, a rideable
 * animal's back is one, a container has a rim, and the class contracts that props gate are checked.
 */
import type { Entity } from '../types';
import type { Figure } from '../figure/types';
import { figureFor, getFigure } from '../figure/items';
import { setTraitSource, type AnchorTraits } from '../figure/anchors';
import { thingProps } from '../structure/anchors';
import { baseWord, defaultMass, heldByGirth, ruleFacts } from './infer';
import { PropsOverrideSchema, PropsSchema, sizeClass, sortFlags, type Flag, type Props, type PropsOverride } from './schema';
import gen from './props.gen.json';
import overrides from './props.overrides.json';

const GEN = gen as unknown as Record<string, unknown>;
const OVER = overrides as unknown as Record<string, unknown>;

/** A batch or override entry, parsed strictly; a bad one is reported once and ignored. */
const parsed = new Map<string, { gen?: Props; over?: PropsOverride }>();
const reported = new Set<string>();
function entries(word: string): { gen?: Props; over?: PropsOverride } {
  let hit = parsed.get(word);
  if (hit) return hit;
  hit = {};
  const model = MODEL_PROPS.get(word);
  if (model) hit.gen = model;
  else if (word in GEN) {
    const r = PropsSchema.safeParse(GEN[word]);
    if (r.success) hit.gen = r.data;
    else report(`props.gen.json: "${word}" does not parse: ${r.error.issues[0]?.message}`);
  }
  if (word in OVER) {
    const r = PropsOverrideSchema.safeParse(OVER[word]);
    if (r.success) hit.over = r.data;
    else report(`props.overrides.json: "${word}" does not parse: ${r.error.issues[0]?.message}`);
  }
  parsed.set(word, hit);
  return hit;
}
function report(msg: string): void {
  if (reported.has(msg)) return;
  reported.add(msg);
  console.warn(msg);
}

/** Generated models' props (§4.6), by word: whole answers, like the batch's (the size class still comes from the
 *  shape). Registered with the model (figure/model.ts compileModel). */
const MODEL_PROPS = new Map<string, Props>();

/**
 * Give a generated word its stated props (null takes them away); returns the ones it had. Memos of the word are
 * dropped, so the next look sees the new props (a figure registered after this derives its anchors with them).
 */
export function registerModelProps(word: string, props: Omit<Props, 'size'> | null): Omit<Props, 'size'> | null {
  const prev = MODEL_PROPS.get(word) ?? null;
  // the size class is the shape's (merge replaces it); 'medium' only fills the field
  if (props) MODEL_PROPS.set(word, { ...props, size: 'medium' } as Props);
  else MODEL_PROPS.delete(word);
  parsed.delete(word);
  byWord.delete(word);
  return prev;
}

/** The words the batch answered and the words with hand edits. */
export function genWords(): string[] {
  return Object.keys(GEN);
}
export function overrideWords(): string[] {
  return Object.keys(OVER);
}

/** The merge for a figure: rules from its own shape, the batch and hand edits by its word. */
function merge(fig: Figure, word: string): Props {
  const facts = ruleFacts(fig);
  const { gen: g, over: o } = entries(word);
  const parts = new Set(fig.parts.map((p) => p.name));
  let out: Props = { ...facts.props };
  if (g) {
    // the batch's answer is whole: what it leaves out (emits, becomes) is none; part materials add to the rules'
    // and a unit it does not name stays the rules' (a part named slice or sheet)
    out = { ...out, emits: undefined, becomes: undefined, ...g, size: facts.props.size };
    if (g.parts || facts.props.parts) out.parts = { ...facts.props.parts, ...g.parts };
    // a batch's unit must name a part of this figure
    if (g.unit && !parts.has(g.unit)) out.unit = facts.props.unit;
  }
  if (o) {
    const { add, drop, note: _note, ...rest } = o;
    void _note;
    out = { ...out, ...rest };
    const flags = new Set<Flag>(out.flags);
    for (const f of add ?? []) flags.add(f);
    for (const f of drop ?? []) flags.delete(f);
    out.flags = sortFlags(flags);
  }
  // a small creature is picked up like a thing (a cat, a snake, a baby): one no thicker than a person's arms go
  // round, or a person-shaped one shorter than a child; whether it is light enough is the lifter's (canLift)
  if (out.flags.includes('alive') && !out.flags.includes('holdable') && !o?.drop?.includes('holdable') && smallCreature(fig, facts.box)) {
    out.flags = sortFlags(new Set<Flag>([...out.flags, 'holdable']));
  }
  for (const k of ['parts', 'unit', 'becomes', 'emits', 'mass', 'conf'] as const) if (out[k] === undefined) delete out[k];
  // an empty map or list (a hand edit clearing the batch's) is none
  if (out.parts && !Object.keys(out.parts).length) delete out.parts;
  if (out.becomes && !Object.keys(out.becomes).length) delete out.becomes;
  if (out.emits && !out.emits.length) delete out.emits;
  if (out.mass === undefined) out.mass = defaultMass(fig, out);
  return out;
}

/** How thick a creature may be to be picked up (the middle one of its sides, metres), and how tall a person-shaped
 *  one (a baby, a doll, a fairy; not a girl, who is carried another way). */
export const CREATURE_GIRTH_M = 1;
export const CREATURE_BIPED_M = 1;
function smallCreature(fig: Figure, box: readonly number[]): boolean {
  if (fig.rig === 'biped') return fig.heightM < CREATURE_BIPED_M;
  const s = [...box].sort((a, b) => a - b);
  return s[1] < CREATURE_GIRTH_M;
}

const byFigure = new WeakMap<Figure, Props>();
/**
 * The props of a figure object (a catalog figure, a variant a harness built, a piece), memoised per figure. A
 * variant of a word (re-proportioned, mirrored, renamed under the word's key or `word~variant`) has its word's
 * props, so its anchors and classes are the word's at any size (a dog scaled 3 times is no mount).
 */
export function propsForFigure(fig: Figure): Props {
  let p = byFigure.get(fig);
  if (!p) {
    const hash = fig.key.indexOf('#');
    const canon = hash > 0 ? null : getFigure(baseWord(fig.key));
    p = hash > 0 ? unitProps(fig, fig.key.slice(0, hash)) : canon && canon !== fig ? propsForFigure(canon) : merge(fig, baseWord(fig.key));
    byFigure.set(fig, p);
  }
  return p;
}

/** Flags a unit cannot keep from its owner: they belong to the owner's shape (its seat, its wheels, its rim). */
const SHAPE_FLAGS = new Set<Flag>(['container', 'openable', 'sittable', 'rideable', 'climbable', 'wearable', 'rollable']);

/** A unit's props: its owner's (material, flags, becomes, emits) with its own size class and mass. A piece that
 *  came off a creature (a head, an arm, a tail) is no longer alive: a thing to pick up like any other. */
function unitProps(piece: Figure, ownerKey: string): Props {
  const owner = getFigure(ownerKey);
  const of = owner ? propsForFigure(owner) : merge(piece, baseWord(ownerKey));
  const facts = ruleFacts(piece);
  const size = sizeClass(Math.max(...facts.box));
  const flags = new Set<Flag>(of.flags.filter((f) => !SHAPE_FLAGS.has(f) && f !== 'alive' && f !== 'holdable'));
  if (size === 'tiny' || size === 'small' || heldByGirth(facts.box)) flags.add('holdable');
  const out: Props = { mat: of.mat, flags: sortFlags(flags), size };
  if (of.parts) {
    const own = new Set(piece.parts.map((p) => p.name));
    const parts = Object.fromEntries(Object.entries(of.parts).filter(([k]) => own.has(k)));
    if (Object.keys(parts).length) out.parts = parts;
  }
  if (of.becomes) out.becomes = of.becomes;
  if (of.emits) out.emits = of.emits;
  // a slice is solid, whatever its owner's fill; a piece of a thing whose real mass is known (a man's 78 kg, not
  // the 180 his part volumes come to) weighs its share of that, and a creature's piece (a cartoon head is big) at
  // most its box's share of its owner's box
  let mass = defaultMass(piece, { ...out, flags: out.flags.filter((f) => f !== 'electric') }, false);
  const whole = owner ? defaultMass(owner, of) : 0;
  if (owner && of.mass !== undefined && whole > of.mass) mass *= of.mass / whole;
  if (owner && of.mass !== undefined && of.flags.includes('alive')) {
    const vol = (b: readonly number[]) => Math.max(1e-9, b[0] * b[1] * b[2]);
    mass = Math.min(mass, of.mass * Math.min(1, vol(facts.box) / vol(ruleFacts(owner).box)));
  }
  out.mass = Math.max(1e-4, Math.round(mass * 1e4) / 1e4);
  return out;
}

const byWord = new Map<string, Props | null>();
/** A catalog word's props (null when the word has no figure), memoised. */
export function figureProps(word: string): Props | null {
  if (byWord.has(word)) return byWord.get(word)!;
  const fig = getFigure(word);
  const p = fig ? propsForFigure(fig) : null;
  byWord.set(word, p);
  return p;
}

/**
 * Props by key: a word, a unit (`cheese#slice`: the owner's props with the slice's size class and mass) or a
 * harness variant (`toaster~mirror`, the word's props on the variant's shape when the harness overlay has it).
 */
export function propsOf(key: string): Props | null {
  const fig = getFigure(key) ?? getFigure(baseWord(key) + (key.includes('#') ? key.slice(key.indexOf('#')) : ''));
  return fig ? propsForFigure(fig) : null;
}

/** An entity's props: a structure's from its parts, a figure's from its word; null for a picture with no figure. */
export function entityProps(e: Pick<Entity, 'word' | 'structure'>): Props | null {
  if (e.structure) return thingProps(e.structure);
  const fig = figureFor(e.word);
  return fig ? propsForFigure(fig) : null;
}

/** The props that decide which anchors a figure has (anchors.ts reads these through its trait source). */
export function anchorTraits(p: Pick<Props, 'flags'>): AnchorTraits {
  const f = new Set(p.flags);
  return {
    sittable: f.has('sittable'),
    rideable: f.has('rideable'),
    alive: f.has('alive'),
    container: f.has('container'),
    holdable: f.has('holdable'),
    wearable: f.has('wearable'),
    electric: f.has('electric'),
    openable: f.has('openable'),
  };
}

setTraitSource((fig) => anchorTraits(propsForFigure(fig)));
