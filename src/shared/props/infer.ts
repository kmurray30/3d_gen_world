/**
 * Props by rule (design §2.2 step 1): free, deterministic and best effort, from what a figure's parts are (kinds),
 * what they are called, its rig, its size and its author sockets. Colour only breaks ties between materials,
 * since it names a material for few parts and makes a toaster's dark parts rubber.
 *
 *  - material: each part's kind or name stem votes with its volume (a wheel is rubber, a screen glass, a creature's
 *    body flesh); parts with no meaning in their name vote for the material the word's own stems name ("wooden
 *    gate", "leather jacket", "toaster"), else for their colour's material at half weight;
 *  - flags follow from the material and the kinds: edible from food, holdable from a size of small or less (or a
 *    long thin thing's girth, a spear's or a broom's) and not alive, sittable from a seat, openable from an opener that moves, rideable from wheels plus a stand or a seat
 *    (or a quadruped big enough to carry a person), alive from any rig but `prop` (the batch flags prop-rig
 *    creatures and unflags rigged toys);
 *  - the size class from the largest extent of the rest box; the unit from a part named like one serving
 *    (slice, sheet, wedge...); a flame heats at its emit anchor;
 *  - the default mass: density x the sum of the part volumes x a fill factor, 0.3 for hollow things (containers,
 *    vehicles, appliances), 1 otherwise; never the box volume, which counts the air round a chair's legs.
 *
 * Rules see only the figure, never props, so anchors (which read props through their trait source) can ask for
 * a figure's props while they are being derived.
 */
import type { Figure, FigPart, Vec3 } from '../figure/types';
import { AUTO_NAME, boxSize, familyOf, nameTokens, partKinds, restGeometry, type PartKind } from '../figure/kinds';
import { DENSITY, sizeClass, sortFlags, type Emit, type Flag, type Material, type Props } from './schema';

/** Name stems that say what a word is made of ("steel gate", "toaster"). Exact tokens, like the kinds lexicon. */
const MAT_LEX = new Map<string, Material>();
const mat = (m: Material, words: string): void => {
  for (const w of words.split(/\s+/).filter(Boolean)) MAT_LEX.set(w, m);
};
mat('wood', 'wood wooden plank planks log trunk branch twig stick timber bark crate barrel oak pine chair bench stool table desk dresser bed bunk door trapdoor gate cabinet shelf easel skateboard bat paddle oar broom house cottage barn cabin shed');
mat('metal', 'metal metallic steel iron chrome tin brass copper gold golden silver aluminium aluminum nail screw bolt chain wire pipe spring anvil sword knife axe car truck plane biplane scooter bike bicycle train bus toaster microwave refrigerator fridge oven kettle stove lantern lamppost bucket pail magnet mailbox lever knob hinge coin key trophy');
mat('glass', 'glass window pane lens bottle jar bulb mirror');
mat('paper', 'paper sheet page book letter card envelope newspaper ream document scroll parchment map poster ticket package parcel cardboard declaration constitution');
mat('cloth', 'cloth fabric curtain cushion pillow blanket sail flag towel rug carpet shirt dress coat scarf sock hat cap rope string yarn bag sack tent canvas mattress quilt sofa couch costume');
mat('leather', 'leather saddle belt boot wallet football');
mat('rubber', 'rubber tyre tire eraser balloon tennis');
mat('stone', 'stone rock boulder pebble brick marble granite concrete statue wall well fountain');
mat('ceramic', 'ceramic porcelain pottery vase mug cup plate saucer bowl teapot piggy');
mat('plant', 'leaf leaves foliage flower petal grass moss bush shrub vine fern blossom tree hedge');
mat('wax', 'wax candle crayon');
mat('ice', 'ice snow snowball icicle snowman');
mat('foam', 'foam sponge');
mat('electronic', 'electronic phone smartphone laptop computer camcorder camera tv television radio keypad circuit chip battery console');
mat('plastic', 'plastic hoverboard switch toy');
mat('food', 'food toast bread cheese watermelon melon apple banana orange cake cookie pizza chocolate chocolates candy sandwich egg carrot pie donut muffin bagel waffle meat sausage marshmallow popcorn potato tomato corn hamburger burger hotdog fries noodle noodles rice soup pancake grape');

/** Name stems that say what a part is made of: materials and things that are only ever one material (a plank, a
 *  pane, a cushion). Object nouns (door, gate, cap) say nothing about a part: a steel gate's leaf is no wood. */
const PART_LEX = new Map<string, Material>();
const part = (m: Material, words: string): void => {
  for (const w of words.split(/\s+/).filter(Boolean)) PART_LEX.set(w, m);
};
part('wood', 'wood wooden plank planks log trunk branch twig timber bark oak pine');
part('metal', 'metal metallic steel iron chrome tin brass copper gold golden silver aluminium aluminum nail screw bolt chain wire spring hinge coin');
part('glass', 'glass pane lens bulb mirror');
part('paper', 'paper page sheet ream envelope cardboard parchment');
part('cloth', 'cloth fabric cushion pillow blanket sail towel rug carpet rope string yarn canvas mattress quilt');
part('leather', 'leather saddle');
part('rubber', 'rubber tyre tire');
part('stone', 'stone rock boulder pebble brick marble granite concrete');
part('ceramic', 'ceramic porcelain');
part('plant', 'leaf leaves foliage flower petal grass moss bush shrub vine fern blossom hedge');
part('wax', 'wax candle crayon');
part('ice', 'ice snow icicle');
part('foam', 'foam sponge');
part('food', 'bread toast cheese melon chocolate truffle');

/** What a part's kind says about its material, where it says anything. */
const KIND_MAT: Partial<Record<PartKind, Material>> = {
  food: 'food',
  liquid: 'liquid',
  drip: 'liquid',
  wheel: 'rubber',
  screen: 'glass',
  lamp: 'glass',
  eyewear: 'glass',
  blade: 'metal',
  jewel: 'metal',
  garment: 'cloth',
  hat: 'cloth',
  curtain: 'cloth',
  sail: 'cloth',
  shoe: 'leather',
  zip: 'metal',
};
/** Body kinds are flesh on a creature. */
const FLESH = new Set<string>(['body', 'face']);

/** A colour's material, the weakest hint: brown wood, grey metal, green plant, else plastic. */
function colourMat(hex: string | undefined): Material {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return 'plastic';
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max > 0 ? (max - min) / max : 0;
  if (sat < 0.12 && max > 0.45 && max < 0.9) return 'metal';
  if (r > g && g > b && sat > 0.3 && max < 0.85 && max > 0.25) return 'wood';
  if (g > r * 1.15 && g > b * 1.1 && sat > 0.3) return 'plant';
  return 'plastic';
}

/** Tokens of a word ("button (mechanical)" -> button, mechanical; "slice of bread" -> slice, of, bread). */
export function wordTokens(word: string): string[] {
  return word
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}
const stemOf = (t: string, lex: Map<string, Material>): Material | undefined => lex.get(t) ?? (t.length > 3 && t.endsWith('s') ? lex.get(t.slice(0, -1)) : undefined);

/** The material a word's own stems name, last stem first ("steel gate" is steel, "box of chocolates" a box). */
export function wordMat(word: string): Material | undefined {
  const toks = wordTokens(word.replace(/\(.*?\)/g, ' '));
  const lead = toks.indexOf('of') > 0 ? toks.slice(0, toks.indexOf('of')) : toks;
  // a modifier that names a material wins over the noun ("leather jacket", "wooden gate", "steel gate")
  for (const t of lead.slice(0, -1)) {
    const m = stemOf(t, MAT_LEX);
    if (m && ['wood', 'metal', 'glass', 'paper', 'cloth', 'leather', 'rubber', 'stone', 'ceramic', 'plastic', 'wax', 'ice'].includes(m)) return m;
  }
  for (const t of [...lead].reverse()) {
    const m = stemOf(t, MAT_LEX);
    if (m) return m;
  }
  for (const t of toks) {
    const m = stemOf(t, MAT_LEX);
    if (m) return m;
  }
  return undefined;
}

const shown = (p: FigPart): boolean => p.scale !== 0 && p.only !== 'paper';

/** A part's own volume, m³: its local box times a shape factor (rings by their tube). */
export function partVolume(fig: Figure, p: FigPart): number {
  const b = restGeometry(fig).local.get(p.name);
  if (!b) return 0;
  const s = boxSize(b);
  const box = Math.max(s[0], 0) * Math.max(s[1], 0) * Math.max(s[2], 0);
  const [w, h, d] = p.size;
  switch (p.shape) {
    case 'box':
      return box;
    case 'ball':
    case 'dome':
      return box * (Math.PI / 6);
    case 'cyl':
      return box * (Math.PI / 4) * ((1 + (p.taper ?? 1) + (p.taper ?? 1) ** 2) / 3);
    case 'capsule':
      return box * 0.7;
    case 'wedge':
      return box * 0.5;
    case 'loft':
      return box * 0.6;
    case 'torus':
      return Math.PI * ((Math.abs(w) + Math.abs(h)) / 2) * Math.PI * (Math.abs(d) / 2) ** 2;
    case 'arc': {
      const tube = p.tube ?? 0.25;
      return Math.PI * Math.abs(w) * (1 - tube) * ((p.arc ?? 180) / 360) * tube * Math.abs(w) * Math.abs(d);
    }
  }
  return box;
}

const UNIT_WORDS = new Set(['slice', 'sheet', 'wedge', 'piece', 'bit', 'chunk', 'segment', 'square', 'bar', 'stick', 'scoop', 'page', 'leaf']);
const CONTAINER_WORDS = new Set(['cup', 'mug', 'bucket', 'pail', 'bowl', 'jar', 'pot', 'vase', 'basket', 'box', 'bin', 'bag', 'sack', 'bottle', 'can', 'tank', 'crate', 'barrel', 'chest', 'package', 'parcel', 'mailbox', 'kettle', 'teapot', 'jug', 'pitcher', 'purse', 'backpack', 'carton', 'tub', 'trough', 'cauldron', 'refrigerator', 'fridge', 'microwave', 'oven']);
const TOASTABLE = new Set(['bread', 'toast', 'bagel', 'waffle', 'bun', 'crumpet', 'muffin', 'pita', 'tortilla', 'sandwich', 'marshmallow']);
const MELTS = new Set(['cheese', 'chocolate', 'chocolates', 'butter', 'icecream', 'candy', 'popsicle', 'jelly']);
const ELECTRIC = new Set(['electric', 'toaster', 'microwave', 'refrigerator', 'fridge', 'laptop', 'phone', 'smartphone', 'camcorder', 'camera', 'computer', 'tv', 'television', 'radio', 'robot', 'blender', 'kettle', 'fan', 'heater', 'hoverboard', 'oven', 'lamp', 'speaker', 'console']);
const SHARP = new Set(['sword', 'knife', 'axe', 'nail', 'needle', 'scissors', 'saw', 'spear', 'dagger', 'arrow', 'pin', 'razor', 'scythe']);
const SOFT = new Set(['pillow', 'cushion', 'plush', 'teddy', 'sofa', 'couch', 'mattress', 'blanket', 'dolly', 'doll', 'tennis', 'sponge']);
const MAGNETIC = new Set(['iron', 'steel', 'nail', 'screw', 'bolt', 'anvil', 'paperclip', 'horseshoe', 'magnet']);
const CLIMBABLE = new Set(['tree', 'ladder', 'bunk', 'rope', 'climbing', 'wall', 'fence', 'rock']);
const THROWABLE = new Set(['ball', 'snowball', 'frisbee', 'boomerang', 'dart', 'pebble', 'football']);
/** Heated through, these burst (an egg), pop (popcorn) or swell (a marshmallow): sim/appliances.ts. */
const BURSTS = new Set(['egg', 'sausage', 'hotdog', 'potato', 'tomato', 'grape', 'yolk']);
const POPS = new Set(['popcorn', 'kernel', 'corn']);
const PUFFS = new Set(['marshmallow']);
const DRINKS = new Set(['water', 'milk', 'juice', 'coffee', 'tea', 'soda', 'lemonade', 'cocoa', 'potion']);
const BUILDINGS = new Set(['house', 'store', 'shop', 'barn', 'cabin', 'cottage', 'castle', 'tower', 'church', 'school', 'hut', 'shed', 'garage', 'booth', 'kiosk', 'tent', 'igloo', 'palace', 'temple', 'station', 'hospital', 'library', 'bakery', 'cafe', 'restaurant', 'hotel', 'museum', 'well']);

/** The rules' answer for a figure, and the facts the default mass and the batch prompt need. */
export interface RuleFacts {
  props: Props;
  /** Each shown part's volume and material (its own, else the main one), for the default mass. */
  volumes: Array<{ part: string; vol: number; mat: Material }>;
  /** The figure's rest box, metres: width (x), height (y), depth (z). */
  box: Vec3;
  /** A building (a house, a store): hollow whatever its flags. */
  building: boolean;
}

const memo = new WeakMap<Figure, RuleFacts>();

/** Props by rule for a figure (memoised per figure object). */
export function ruleFacts(fig: Figure): RuleFacts {
  const hit = memo.get(fig);
  if (hit) return hit;
  const out = infer(fig);
  memo.set(fig, out);
  return out;
}
export function ruleProps(fig: Figure): Props {
  return ruleFacts(fig).props;
}

/** The word a figure stands for: its key without a harness variant (`toaster~mirror`) or piece (`cheese#slice`). */
export function baseWord(key: string): string {
  return key.replace(/#.*$/, '').replace(/~.*$/, '');
}

function infer(fig: Figure): RuleFacts {
  const g = restGeometry(fig);
  const kinds = partKinds(fig);
  const word = baseWord(fig.key);
  const toks = new Set(wordTokens(word));
  const creature = fig.rig !== 'prop';
  const wm = wordMat(word);
  const kindOf = (n: string) => kinds.get(n)?.kind;

  /* ----- material ----- */
  const own = new Map<string, Material>();
  const score = new Map<Material, number>();
  const vote = (m: Material, v: number) => score.set(m, (score.get(m) ?? 0) + v);
  const vols: Array<{ part: string; vol: number; mat?: Material }> = [];
  for (const p of fig.parts) {
    if (!shown(p)) continue;
    const vol = partVolume(fig, p);
    const k = kindOf(p.name);
    let m: Material | undefined;
    // a part's own name says most (leaves are a plant, whatever the kinds lexicon calls them), then its kind
    if (!AUTO_NAME.test(p.name) && !(creature && k && FLESH.has(familyOf(k)))) for (const t of nameTokens(p.name)) if ((m = stemOf(t, PART_LEX))) break;
    m ??= k ? KIND_MAT[k] : undefined;
    if (!m && creature && k && FLESH.has(familyOf(k))) m = 'flesh';
    if (m) own.set(p.name, m);
    vols.push({ part: p.name, vol, mat: m });
    if (m) vote(m, vol);
    else if (creature) vote('flesh', vol);
    else if (wm) vote(wm, vol);
    else vote(colourMat(p.color), vol * 0.5);
  }
  // the word's own material weighs as much as half the thing, so a toaster's black slot plates stay metal
  const total = vols.reduce((s, x) => s + x.vol, 0);
  if (wm && !creature) vote(wm, total * 0.5);
  let main: Material = creature ? 'flesh' : (wm ?? 'plastic');
  let best = -1;
  for (const [m, v] of [...score.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (v > best + 1e-12) {
      best = v;
      main = m;
    }
  }
  // a liquid thing is liquid, a food thing food, however much of it is decoration
  if (toks.has('puddle') || toks.has('water')) main = 'liquid';
  const parts: Record<string, Material> = {};
  for (const [name, m] of own) if (m !== main && !AUTO_NAME.test(name)) parts[name] = m;

  /* ----- what the parts and sockets say ----- */
  const has = (k: PartKind) => [...kinds.values()].some((t) => t.kind === k);
  const socket = (kind: string) => (fig.sockets ?? []).some((s) => s.kind === kind);
  const seat = has('seat') || socket('seat');
  const stand = has('stand');
  const wheels = has('wheel');
  const inside = socket('inside');
  const opener = fig.parts.some((p) => {
    const k = kindOf(p.name);
    return !!k && familyOf(k) === 'opener' && (p.mover?.kind === 'swing' || p.mover?.kind === 'slide');
  });
  const box = boxSize(g.all);
  const size = sizeClass(Math.max(...box));
  const small = size === 'tiny' || size === 'small';

  /* ----- flags ----- */
  const flags = new Set<Flag>();
  const any = (set: Set<string>) => [...toks].some((t) => set.has(t) || (t.endsWith('s') && set.has(t.slice(0, -1))));
  if (creature) flags.add('alive');
  if (main === 'food') flags.add('edible');
  if (flags.has('edible') && any(TOASTABLE)) flags.add('toastable');
  if (main === 'wax' || main === 'ice' || main === 'plastic' || (main === 'food' && any(MELTS))) flags.add('meltable');
  if (['wood', 'paper', 'cloth', 'plant', 'wax', 'foam', 'leather'].includes(main)) flags.add('flammable');
  if (main === 'liquid') {
    flags.add('liquid');
    flags.add('pourable');
  }
  if (any(DRINKS)) flags.add('drinkable');
  if (main === 'metal') flags.add('conductive');
  if (main === 'metal' && any(MAGNETIC) && !toks.has('magnet')) flags.add('magnetic');
  if (toks.has('magnet')) flags.add('magnet');
  if (main === 'glass' || main === 'ceramic') flags.add('breakable');
  if (inside || any(CONTAINER_WORDS)) flags.add('container');
  if (opener) flags.add('openable');
  const rideable = !creature ? wheels && (stand || seat) : fig.rig === 'quad' && fig.heightM >= 1.2;
  if (rideable) flags.add('rideable');
  if (seat && !rideable && !creature) flags.add('sittable');
  if ((small || heldByGirth(box)) && !creature) flags.add('holdable');
  const wearVol = vols.filter((x) => {
    const k = kindOf(x.part);
    return k && familyOf(k) === 'wear';
  });
  if (!creature && wearVol.reduce((s, x) => s + x.vol, 0) > 0.5 * total) flags.add('wearable');
  // round: a ball makes most of it, and the whole is about as wide as it is tall
  const sorted = [...box].sort((a, b) => a - b);
  const ballish = sorted[0] >= 0.75 * sorted[2] && vols.some((x) => fig.parts.find((q) => q.name === x.part)!.shape === 'ball' && x.vol >= 0.5 * total);
  if (!creature && ballish) flags.add('rollable');
  if (!creature && DENSITY[main] < 1000 && main !== 'liquid') flags.add('floats');
  if (!creature && (has('screen') || (has('lamp') && !has('flame')) || any(ELECTRIC))) flags.add('electric');
  if ((has('blade') && main === 'metal') || any(SHARP)) flags.add('sharp');
  if (main === 'cloth' || main === 'foam' || any(SOFT)) flags.add('soft');
  if (flags.has('holdable') && (ballish || any(THROWABLE))) flags.add('throwable');
  if (any(CLIMBABLE) && !small) flags.add('climbable');
  if (has('flame')) flags.add('hot');
  if (main === 'ice') flags.add('cold');
  if (main === 'food' && any(BURSTS)) flags.add('bursts');
  if (main === 'food' && any(POPS)) flags.add('pops');
  if (main === 'food' && any(PUFFS)) flags.add('puffs');

  /* ----- unit, emits ----- */
  let unit: string | undefined;
  for (const p of fig.parts) {
    if (!shown(p) || AUTO_NAME.test(p.name)) continue;
    const t = nameTokens(p.name)[0];
    if (t && UNIT_WORDS.has(t) && (p.piece || kindOf(p.name) === 'food')) {
      unit = p.name;
      break;
    }
  }
  const emits: Emit[] = [];
  const flame = fig.parts.find((p) => kindOf(p.name) === 'flame');
  if (flame) emits.push({ event: 'heat', at: '@emit', ...(flame.mover?.kind === 'light' ? { when: '@light' } : {}), temp: 600, power: 1 });

  const props: Props = {
    mat: main,
    ...(Object.keys(parts).length ? { parts } : {}),
    flags: sortFlags(flags).slice(0, 12),
    size,
    ...(unit ? { unit } : {}),
    ...(emits.length ? { emits } : {}),
  };
  const building = !creature && any(BUILDINGS);
  return { props, volumes: vols.map((x) => ({ part: x.part, vol: x.vol, mat: x.mat ?? main })), box, building };
}

/** How thick a long thing may be and still go in a hand (its girth: the middle one of its three sides), and how
 *  long it may be: a spear, a broom, a cane, a whip or a stick is held by its middle or its handle, whatever its
 *  length. */
export const HAND_GIRTH_M = 0.45;
export const HAND_LENGTH_M = 2.6;
/** Whether a box (metres) is a long thin thing a hand closes round: its girth no more than HAND_GIRTH_M, its
 *  length no more than HAND_LENGTH_M. */
export function heldByGirth(box: readonly number[]): boolean {
  const s = [...box].sort((a, b) => a - b);
  return s[1] <= HAND_GIRTH_M && s[2] <= HAND_LENGTH_M;
}

/** Hollow things weigh 0.3 of their solid volume: containers, vehicles, appliances, buildings. */
export function fillFactor(flags: readonly Flag[], building = false): number {
  const f = new Set(flags);
  if (f.has('alive')) return 1;
  return building || f.has('container') || f.has('rideable') || f.has('electric') ? 0.3 : 1;
}

/** The default mass, kg: density x the part volumes x the fill factor, each part by its own material where it has
 *  one (`props.parts`, else what the rules found), else the thing's. */
export function defaultMass(fig: Figure, props: Pick<Props, 'mat' | 'parts' | 'flags'>, building = ruleFacts(fig).building): number {
  const facts = ruleFacts(fig);
  const fill = fillFactor(props.flags, building);
  let kg = 0;
  for (const v of facts.volumes) {
    const m = props.parts?.[v.part] ?? (v.mat === facts.props.mat ? props.mat : v.mat);
    kg += DENSITY[m] * v.vol * fill;
  }
  return Math.max(1e-4, Math.round(kg * 1e4) / 1e4);
}
