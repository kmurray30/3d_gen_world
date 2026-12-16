/**
 * Part kinds: what each part of a code-drawn figure is (a hand, a lid, a lever, a seat), from a closed list of 82
 * in 13 families, so programs, anchors and the theme contract can talk about parts without knowing their names.
 *
 * A part's kind comes from the first of these that answers (design §1.1):
 *  1. kinds.overrides.json, keyed by figure key then part name (hand fixes and reviewed answers of the LLM batch);
 *  2. the author: `kind` on the part (PartOpts.kind in dsl.ts);
 *  3. the kit: the joint names the person, quadruped, bird, dragon, fish, bug and snake kits give their parts;
 *  4. the lexicon: name stems matched exactly, never by prefix. The name is split at `_` and camelCase, digits and
 *     side letters are dropped, the whole name joined is tried first (headLight is a headlight) and then each
 *     token in order, the first stem winning (hat_cap_0 is a hat); `hat_<kind>` parts are decided by their second
 *     token (hat_mohawk_3 is hair, hat_catears_1 an ear), and `wear_<thing>` parts are clothing unless the second
 *     token is a stem (wear_whistle is a jewel);
 *  5. fallbacks: the part's mover (swing: door, lid or flap by orientation; slide: lever or drawer; spin: wheel or
 *     rotor; light: lamp) and `piece: true` (piece).
 *
 * Sides come from geometry, never names: 'l' when a point's x is over 0.15 of the figure's half width to its left
 * (+x), 'r' when as far to its right, else 'c'. `FigPart.side` means paper front or back and is not touched.
 */
import type { Figure, FigPart, Vec3 } from './types';
import { apply, shapePoints, solve, type Frame } from './math';
import overrides from './kinds.overrides.json';

export const KIND_FAMILIES = {
  body: ['head', 'neck', 'torso', 'pelvis', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'tail', 'wing', 'fin', 'segment', 'antenna', 'claw', 'horn', 'proboscis', 'tentacle', 'shell', 'mane'],
  face: ['jaw', 'snout', 'ear', 'eye', 'brow', 'tongue', 'cheek', 'face'],
  wear: ['hair', 'hat', 'eyewear', 'garment', 'shoe', 'jewel'],
  opener: ['door', 'lid', 'hatch', 'drawer', 'gate', 'flap', 'curtain', 'zip'],
  control: ['lever', 'button', 'switch', 'knob', 'crank', 'trigger', 'pedal'],
  rotor: ['wheel', 'propeller', 'rotor', 'fan', 'turntable', 'clock_hand', 'pendulum'],
  light: ['lamp', 'screen'],
  emit: ['flame', 'nozzle', 'drip'],
  struct: ['body', 'post', 'opening', 'blade', 'sail'],
  support: ['base', 'surface', 'seat', 'stand', 'backrest', 'leg_struct'],
  grip: ['held_item', 'handle'],
  content: ['food', 'liquid', 'cargo', 'piece', 'subject'],
  deco: ['label', 'deco'],
} as const;
export type KindFamily = keyof typeof KIND_FAMILIES;
export type PartKind = (typeof KIND_FAMILIES)[KindFamily][number];
export const PART_KINDS: readonly PartKind[] = Object.values(KIND_FAMILIES).flat() as PartKind[];
const FAMILY = new Map<PartKind, KindFamily>();
for (const [fam, list] of Object.entries(KIND_FAMILIES) as Array<[KindFamily, readonly PartKind[]]>) for (const k of list) FAMILY.set(k, fam);
export const familyOf = (k: PartKind): KindFamily => FAMILY.get(k)!;
export const isPartKind = (v: unknown): v is PartKind => typeof v === 'string' && FAMILY.has(v as PartKind);

export type Side = 'l' | 'r' | 'c';
/** The side of a point at x (figure space, +x the figure's left) for a figure of half width `halfW`. */
export function sideOf(x: number, halfW: number): Side {
  const t = 0.15 * Math.max(halfW, 1e-6);
  return x > t ? 'l' : x < -t ? 'r' : 'c';
}

/* ----- the lexicon ----- */

const LEX = new Map<string, PartKind>();
const put = (k: PartKind, words: string): void => {
  for (const w of words.split(/\s+/).filter(Boolean)) LEX.set(w, k);
};
put('head', 'head skull');
put('neck', 'neck');
put('torso', 'torso chest thorax ribcage bust');
put('pelvis', 'hips hip pelvis waist');
put('upper_arm', 'arm upperarm shoulder');
put('forearm', 'fore forearm elbow');
put('hand', 'hand palm fist mitten glove fingers finger thumb');
put('thigh', 'leg thigh haunch');
put('shin', 'shin calf knee');
put('foot', 'foot feet paw hoof hooves toe toes talon talons');
put('tail', 'tail stinger tailfin tuft');
put('wing', 'wing elytra membrane');
put('fin', 'fin flipper dorsal fluke');
put('segment', 'seg segment coil abdomen');
put('antenna', 'antenna antennae feeler eyestalk');
put('claw', 'claw pincer pinch nipper mandible');
put('horn', 'horn antler tusk spike quill');
put('proboscis', 'proboscis');
put('tentacle', 'tentacle');
put('shell', 'shell carapace cocoon');
put('mane', 'mane crest comb wattle ruff frill');
put('jaw', 'jaw mouth lip lips beak bill muzzle');
put('snout', 'snout nose nostril');
put('ear', 'ear');
put('eye', 'eye pupil iris glint eyelid eyeball');
put('brow', 'brow eyebrow');
put('tongue', 'tongue');
put('cheek', 'cheek blush');
put('face', 'face');
put('hair', 'hair bangs hairback hairlong ponytail pigtail bun braid beard moustache mustache longbeard wig fringe mohawk afro');
put('hat', 'hat cap helmet crown tiara hood beret bonnet turban beanie bowler sombrero fedora');
put('eyewear', 'glasses sunglasses goggles monocle lens shades eyepatch');
put('garment', 'garment shirt skirt coat cape cloak gown dress robe apron vest jacket scarf tie bowtie collar sleeve sock tutu toga kilt shorts pants bib mask veil belt sash poncho kimono overalls labcoat armor armour suit backpack satchel');
put('shoe', 'shoe boot slipper sandal skate stilt flipflop');
put('jewel', 'bead beads ring pendant necklace earring gem jewel medal badge brooch locket bracelet whistle stethoscope');
put('held_item', 'held handset receiver mic microphone remote rattle maraca');
put('door', 'door');
put('lid', 'lid cork stopper');
put('hatch', 'hatch trapdoor portcullis');
put('drawer', 'drawer till');
put('gate', 'gate barrier boom');
put('flap', 'flap cover awning page visor shutter louvre canopy rudder');
put('curtain', 'curtain drape blind');
put('zip', 'zip zipper');
put('lever', 'lever throttle joystick tiller latch plunger');
put('button', 'button btn key buzzer');
put('switch', 'switch toggle rocker');
put('knob', 'knob dial valve tap faucet handwheel');
put('crank', 'crank winch windlass');
put('trigger', 'trigger');
put('pedal', 'pedal treadle');
put('wheel', 'wheel tyre tire caster roller track');
put('propeller', 'propeller prop impeller');
put('rotor', 'rotor blades vane');
put('fan', 'fan turbine');
put('turntable', 'turntable platter carousel spinner reel spool drum gear cog pulley');
put('clock_hand', 'minute hour needle pointer');
put('pendulum', 'pendulum clapper chime bell swing');
put('lamp', 'lamp bulb light lantern led glow neon beacon flash flashlight spotlight headlight taillight siren strobe indicator');
put('screen', 'screen display monitor tv readout');
put('flame', 'flame fire wick ember embers torch spark flare');
put('nozzle', 'nozzle spout chimney exhaust funnel jet cannon barrel turret hose shower sprinkler snorkel trumpet');
put('drip', 'drip drop droplet tear bubble puff smoke steam');
put('body', 'body walls wall panel fascia tub basin dish pod housing case casing cabinet chassis frame hull fuselage cab cabin core block tank bowl pot jar bottle can cup mug jug vase bucket basket bag sack crate machine console kiosk');
put('post', 'post pole mast column pillar stem shaft stick rod staff pin spindle axle jib');
put('opening', 'slot slit opening hole pocket hoop');
put('blade', 'blade edge knife sword saw axe axehead scissors shears razor scythe sickle chisel spade shovel trowel spatula tine fork prong spear spearhead arrow dart nail tip point nib bristles brush broom mop pen pencil crayon chalk wand hook ladle spoon whisk hammerhead hammer mallet club bat racket paddle oar cue pick pickaxe drill');
put('sail', 'sail flag banner pennant kite parachute balloon canvas tarp cloth towel napkin blanket quilt rug carpet streamer');
put('base', 'base stand pedestal plinth socle floor skid runner tripod foot_stand');
put('surface', 'top tabletop counter shelf tray plate board slab desk table roof mat griddle hob burner stove step stairs rung ramp bed');
put('seat', 'seat saddle cushion stool perch');
put('stand', 'deck platform footboard footrest footplate stirrup');
put('backrest', 'back backrest headrest headboard armrest rail railing banister');
put('handle', 'handle hanger knocker grip hilt haft strap loop bail handlebar handlebars bar tbar steering stock rope chain string leash reins rein cord');
put('food', 'slice crumb bite fruit berry cherry apple egg yolk cheese bread patty meat sausage fries muffin cookie cake candy sweet icing frosting cream sprinkles topping seed nut bean pea leaf leaves petal flower bloom rose bud sprout kernel grape olive noodle rice dumpling scoop crust');
put('liquid', 'water liquid coffee tea milk juice wine beer soup sauce paint ink oil lava goo slime jelly brew potion fill foam froth puddle pool pond syrup');
put('cargo', 'cargo load parcel package gift present ball coin token die dice puck marble toy doll pawn passenger pilot rider driver');
put('piece', 'half chunk shard fragment lump nugget twig stone rock pebble boulder');
put('subject', 'statue figurine');
put('label', 'label sign plaque card letter text logo sticker poster picture painting photo map ticket stamp book tag');
put('deco', 'stripe band trim dot spots pattern rivet stud seam stitch patch emblem heart star swirl curl mark marks scale scales freckle whisker feather plume pompom tassel bow ribbon pillow pillows window pane glass porthole vent grille pat');

/** `hat()` names hair, ears and ornaments `hat_<kind>` too: their second token decides (accessories.ts). */
const HAT_SECOND: Record<string, PartKind> = { mohawk: 'hair', afro: 'hair', catears: 'ear', bunnyears: 'ear', horns: 'horn', antennae: 'antenna', halo: 'deco', flower: 'deco', bow: 'deco', headband: 'deco' };

/** Shape-and-number names the builder makes up (box3, cyl12, label2): no meaning to read in them. */
export const AUTO_NAME = /^(ball|capsule|box|cyl|torus|wedge|dome|arc|loft|label|star|heart|x|q|p|part)\d+$/;

/** A crowd built from several kit figures prefixes each one's joints: aarm, bfore, c_leg (member a, b, c). */
const MEMBER = /^([a-h])_?(arm|fore|hand|leg|shin|foot|hips|torso|head|face|ear|bangs|hair|paw|neck|snout|nose|body|eye|tail)$/;
const SIDE_TOKEN = /^(l|r|f|b|c|m|fl|fr|bl|br|rl|rr|lf|rf|lb|rb|ml|mr|left|right)$/;

/** A part name as lower-case word tokens: split at `_`, `-`, `~`, `.` and camelCase, digits and side letters dropped. */
export function nameTokens(name: string): string[] {
  const spaced = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ');
  return spaced
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t && !/^\d+$/.test(t) && !SIDE_TOKEN.test(t));
}

const stem = (t: string): PartKind | undefined => LEX.get(t) ?? (t.length > 3 && t.endsWith('s') ? LEX.get(t.slice(0, -1)) : undefined);

/** The lexicon's kind for a part name (no context), or undefined. Exact stems only: `hand` never reaches `handle`. */
export function lexiconKind(name: string): PartKind | undefined {
  if (AUTO_NAME.test(name)) return undefined;
  let toks = nameTokens(name);
  if (toks.length === 1 && MEMBER.test(toks[0])) toks = [MEMBER.exec(toks[0])![2]];
  if (!toks.length) return undefined;
  if (toks[0] === 'hat' && toks[1] && HAT_SECOND[toks[1]]) return HAT_SECOND[toks[1]];
  // `wear()` names what it puts on `wear_<thing>`: a stem there decides, else it is clothing
  if (toks[0] === 'wear' && toks[1]) return stem(toks[1]) ?? 'garment';
  if (toks.length > 1) {
    const joined = stem(toks.join(''));
    if (joined) return joined;
  }
  for (const t of toks) {
    const k = stem(t);
    if (k) return k;
  }
  return undefined;
}

/* ----- kit joint names, per rig ----- */

const HAIR_JOINT = /^(hairBack|bangs|hairLong|bun|pigtail[LR]|spike-?[\d.]+)$/;
const KIT: Partial<Record<Figure['rig'], Record<string, PartKind>>> = {
  biped: { hips: 'pelvis', torso: 'torso', head: 'head', face: 'face', earL: 'ear', earR: 'ear', armL: 'upper_arm', armR: 'upper_arm', foreL: 'forearm', foreR: 'forearm', handL: 'hand', handR: 'hand', legL: 'thigh', legR: 'thigh', shinL: 'shin', shinR: 'shin', footL: 'foot', footR: 'foot', skirt: 'garment' },
  quad: { body: 'torso', belly: 'deco', neck: 'neck', head: 'head', snout: 'snout', nose: 'snout', eyeL: 'eye', eyeR: 'eye', glintL: 'eye', glintR: 'eye', earL: 'ear', earR: 'ear', tail: 'tail', tailTuft: 'tail', legFL: 'thigh', legFR: 'thigh', legBL: 'thigh', legBR: 'thigh', pawFL: 'foot', pawFR: 'foot', pawBL: 'foot', pawBR: 'foot' },
  bird: { body: 'torso', head: 'head', beak: 'jaw', wattle: 'mane', eyeL: 'eye', eyeR: 'eye', wingL: 'wing', wingR: 'wing', tail: 'tail', legL: 'thigh', legR: 'thigh', toesL: 'foot', toesR: 'foot' },
  dragon: { body: 'torso', belly: 'deco', neck1: 'neck', neck2: 'neck', neckBelly: 'deco', head: 'head', snout: 'snout', jaw: 'jaw', toothL: 'deco', toothR: 'deco', nostrilL: 'snout', nostrilR: 'snout', eyeL: 'eye', eyeR: 'eye', glintL: 'eye', glintR: 'eye', browL: 'brow', browR: 'brow', hornL: 'horn', hornR: 'horn', frillL: 'mane', frillR: 'mane', flame: 'flame', flameCore: 'flame', spade: 'tail', spadeBase: 'tail', legFL: 'thigh', legFR: 'thigh', legBL: 'thigh', legBR: 'thigh', clawFL: 'foot', clawFR: 'foot', clawBL: 'foot', clawBR: 'foot', wingL: 'wing', wingR: 'wing', membraneL: 'wing', membraneR: 'wing', wingTipL: 'wing', wingTipR: 'wing', membraneTipL: 'wing', membraneTipR: 'wing', elbowClawL: 'claw', elbowClawR: 'claw' },
  fish: { body: 'torso', belly: 'deco', tail: 'tail', dorsal: 'fin', finL: 'fin', finR: 'fin', eyeL: 'eye', eyeR: 'eye', glintL: 'eye', glintR: 'eye' },
  bug: { body: 'torso', abdomen: 'segment', head: 'head', eyeL: 'eye', eyeR: 'eye', antennaL: 'antenna', antennaR: 'antenna', wingL: 'wing', wingR: 'wing' },
  snake: { head: 'head', hood: 'mane', eyeL: 'eye', eyeR: 'eye', tongue: 'tongue' },
};

function kitKind(p: FigPart, rig: Figure['rig']): PartKind | undefined {
  const k = KIT[rig]?.[p.name];
  if (k) return k;
  if (rig === 'biped' && p.parent === 'head' && (HAIR_JOINT.test(p.name) || p.name === 'tail')) return 'hair';
  if (rig === 'bird' && /^(comb|feather)\d+$/.test(p.name)) return p.name.startsWith('comb') ? 'mane' : 'tail';
  if (rig === 'dragon' && /^(spike\d+)$/.test(p.name)) return 'horn';
  if (rig === 'dragon' && /^tail\d+$/.test(p.name)) return 'tail';
  if (rig === 'bug' && /^leg\d+[LR]$/.test(p.name)) return 'thigh';
  if (rig === 'snake' && /^seg\d+$/.test(p.name)) return 'segment';
  if (rig === 'fish' && /^stripe\d+$/.test(p.name)) return 'deco';
  if (rig === 'bug' && /^stripe\d+$/.test(p.name)) return 'deco';
  return undefined;
}

/* ----- context rules for a few words, and the mover fallback ----- */

const LIGHTISH = new Set<KindFamily>(['light', 'emit']);

function contextual(k: PartKind, p: FigPart, fig: Figure, hasHead: boolean): PartKind {
  const creature = fig.rig !== 'prop' || hasHead;
  const toks = nameTokens(p.name);
  // a prop's cap or hood is a lid; a creature's a hat
  if ((k === 'hat') && !creature && (toks[0] === 'cap' || toks[0] === 'hood')) return 'lid';
  // a creature's back is its torso; a chair's a backrest
  if (k === 'backrest' && creature && toks[0] === 'back') return 'torso';
  // a tool's head (a hammer's, an axe's, a mop's) is its working end
  if (k === 'head' && fig.rig === 'prop' && /hammer|axe|mallet|club|pick|mop|broom|shower|bolt|screw|nail|pin|brush|rake|shovel|spade/i.test(fig.key + ' ' + p.name)) return 'blade';
  // a table's legs hold it up; a creature's walk
  if (k === 'thigh' && !creature) return 'leg_struct';
  if (k === 'body' && creature) return 'torso';
  // a spinning blade is a rotor
  if (k === 'blade' && p.mover?.kind === 'spin') return 'rotor';
  // a light mover on a part named for something else (a store's window lights, a pilot light) is a lamp
  if (p.mover?.kind === 'light' && !LIGHTISH.has(familyOf(k)) && familyOf(k) !== 'face') return 'lamp';
  // a named opening that moves (a car window that winds down) is the mover's kind
  if (k === 'opening' && p.mover) return moverKind(p, fig) ?? k;
  return k;
}

/** The fallback from a part's mover: swing by its orientation, slide by direction, spin by axle, light. */
function moverKind(p: FigPart, fig: Figure): PartKind | undefined {
  const m = p.mover;
  if (!m) return undefined;
  const ax = m.axis ?? (m.kind === 'slide' || m.kind === 'spin' ? 'z' : 'x');
  if (m.kind === 'light') return 'lamp';
  if (m.kind === 'slide') return ax === 'y' ? 'lever' : 'drawer';
  if (m.kind === 'spin') {
    // a wheel turns about a horizontal axle near the ground; anything else spinning is a rotor
    const b = restGeometry(fig).world.get(p.name);
    const low = b ? b.min[1] < 0.15 * Math.max(fig.heightM, 1e-6) : false;
    return ax !== 'y' && low ? 'wheel' : 'rotor';
  }
  // swing: about a vertical axis a door, a thin flat part about a horizontal one a lid, else a flap
  if (ax === 'y') return 'door';
  const s = p.size;
  return s[1] <= Math.min(s[0], s[2]) ? 'lid' : 'flap';
}

/* ----- rest geometry, shared with anchors.ts ----- */

export interface Box {
  min: Vec3;
  max: Vec3;
}
export interface RestGeometry {
  frames: Map<string, Frame>;
  /** Each part's own solid as an axis-aligned box in its joint frame. */
  local: Map<string, Box>;
  /** Each part's solid as an axis-aligned box in figure space, at rest. */
  world: Map<string, Box>;
  /** Every visible part together, in figure space. */
  all: Box;
}
const geoMemo = new WeakMap<Figure, RestGeometry>();
const emptyBox = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
const grow = (b: Box, v: Vec3): void => {
  for (let i = 0; i < 3; i++) {
    if (v[i] < b.min[i]) b.min[i] = v[i];
    if (v[i] > b.max[i]) b.max[i] = v[i];
  }
};
export const boxCentre = (b: Box): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
export const boxSize = (b: Box): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];

/** Rest frames and boxes of a figure's parts, memoised per figure. Parts drawn at scale 0 still get boxes. */
export function restGeometry(fig: Figure): RestGeometry {
  const hit = geoMemo.get(fig);
  if (hit) return hit;
  const frames = solve(fig);
  const local = new Map<string, Box>();
  const world = new Map<string, Box>();
  const all = emptyBox();
  for (const p of fig.parts) {
    const f = frames.get(p.name)!;
    const lb = emptyBox();
    const wb = emptyBox();
    for (const q of shapePoints(p)) {
      grow(lb, q);
      const w = apply(f.R, q);
      const v: Vec3 = [w[0] + f.T[0], w[1] + f.T[1], w[2] + f.T[2]];
      grow(wb, v);
      if (p.scale !== 0) grow(all, v);
    }
    local.set(p.name, lb);
    world.set(p.name, wb);
  }
  if (!Number.isFinite(all.min[0])) {
    all.min = [0, 0, 0];
    all.max = [0, 0, 0];
  }
  const g = { frames, local, world, all };
  geoMemo.set(fig, g);
  return g;
}

/** The side of a part: of its box centre at rest. */
export function partSide(fig: Figure, part: string): Side {
  const b = restGeometry(fig).world.get(part);
  return b ? sideOf(boxCentre(b)[0], fig.halfW) : 'c';
}

/* ----- the tagger ----- */

export type KindSource = 'override' | 'author' | 'kit' | 'lexicon' | 'mover' | 'piece';
export interface KindTag {
  kind: PartKind;
  src: KindSource;
}
const OVERRIDES = overrides as unknown as Record<string, Record<string, string>>;
const tagMemo = new WeakMap<Figure, Map<string, KindTag>>();

/** Every part's kind (parts with none are left out), memoised per figure. */
export function partKinds(fig: Figure): Map<string, KindTag> {
  const hit = tagMemo.get(fig);
  if (hit) return hit;
  const out = new Map<string, KindTag>();
  const over = OVERRIDES[fig.key] ?? {};
  const hasHead = fig.parts.some((p) => p.role === 'head' || lexiconKind(p.name) === 'head' || kitKind(p, fig.rig) === 'head');
  for (const p of fig.parts) {
    const o = over[p.name];
    if (o && isPartKind(o)) {
      out.set(p.name, { kind: o, src: 'override' });
      continue;
    }
    if (p.kind && isPartKind(p.kind)) {
      out.set(p.name, { kind: p.kind, src: 'author' });
      continue;
    }
    const kit = kitKind(p, fig.rig);
    if (kit) {
      out.set(p.name, { kind: kit, src: 'kit' });
      continue;
    }
    const lex = lexiconKind(p.name);
    if (lex) {
      out.set(p.name, { kind: contextual(lex, p, fig, hasHead), src: 'lexicon' });
      continue;
    }
    const mk = moverKind(p, fig);
    if (mk) {
      out.set(p.name, { kind: mk, src: 'mover' });
      continue;
    }
    if (p.piece) out.set(p.name, { kind: 'piece', src: 'piece' });
  }
  tagMemo.set(fig, out);
  return out;
}

export function kindOf(fig: Figure, part: string): PartKind | undefined {
  return partKinds(fig).get(part)?.kind;
}

/** Whether the overrides file has answers for a figure (the LLM batch's, once reviewed). */
export function hasOverrides(key: string): boolean {
  return key in OVERRIDES;
}

/* ----- the joint map ----- */

const SIDE_NAME: Record<Side, string> = { l: 'L', r: 'R', c: '' };
const jointMemo = new WeakMap<Figure, Record<string, string>>();

/**
 * Canonical joint names to part names, by kind and side, so a clip can address `thighL` on a figure whose left
 * thigh is called anything (a bug's `leg0L`, a renamed variant's `limbA`). Each kind numbers its parts per side in
 * canonical order (x, then z, then y of their joints at rest): thighL, thighR, thighL2, thighR2...
 */
export function jointMap(fig: Figure): Record<string, string> {
  const hit = jointMemo.get(fig);
  if (hit) return hit;
  const g = restGeometry(fig);
  const kinds = partKinds(fig);
  const groups = new Map<string, Array<{ name: string; at: Vec3 }>>();
  for (const p of fig.parts) {
    const k = kinds.get(p.name)?.kind;
    if (!k) continue;
    const fam = familyOf(k);
    if (fam !== 'body' && fam !== 'face') continue;
    const at = g.frames.get(p.name)!.T;
    const key = k + SIDE_NAME[sideOf(boxCentre(g.world.get(p.name)!)[0], fig.halfW)];
    const list = groups.get(key) ?? [];
    list.push({ name: p.name, at });
    groups.set(key, list);
  }
  const out: Record<string, string> = {};
  for (const [key, list] of groups) {
    list.sort((a, b) => canonicalCompare(a.at, b.at));
    list.forEach((x, i) => (out[i ? `${key}${i + 1}` : key] = x.name));
  }
  jointMemo.set(fig, out);
  return out;
}

/** Canonical order of rest points: x, then z, then y, with 1 mm tolerance. */
export function canonicalCompare(a: Vec3, b: Vec3): number {
  for (const i of [0, 2, 1]) {
    const d = a[i] - b[i];
    if (Math.abs(d) > 1e-3) return d;
  }
  return 0;
}
