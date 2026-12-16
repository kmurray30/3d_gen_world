/**
 * Generated models (design §4.6): a thing the catalog has no figure for, written by the LLM as data in the
 * catalog builder's own terms, and turned into a figure by the builder itself (`m(word)` … `done()`, dsl.ts) or,
 * for creatures, by the catalog kits (`person()`, `quadruped()`, kit.ts) with the model's parts as extras.
 *
 * Lengths are in units of `h`, the thing's real height in metres as the model states it: a part at y 0.5 is
 * halfway up. Figure space as in dsl.ts: feet on y = 0, +y up, +z the front, +x the thing's left.
 *
 * `compileModel` builds a model and registers it under its word (its figure and its props), the same way on the
 * server (which checks it) and on every client that receives it (§4.8: binding happens in the receiving engine),
 * so every engine draws, derives anchors for and simulates the same thing. `checkModel` is the shape half of the
 * model job's checks (§4.6); the server adds the offer simulation (src/server/gen/model-lab.ts).
 */
import { z } from 'zod';
import { m, withSockets, type PartOpts } from './dsl';
import { person, quadruped, type HairStyle, type PersonOpts, type QuadOpts } from './kit';
import { withProgram } from './act';
import { getFigure, registerFigure } from './items';
import { C } from './colors';
import { PART_KINDS, boxCentre, boxSize, restGeometry, type Box, type PartKind } from './kinds';
import { ANCHOR_TYPES, anchorsOf, canonicalJson, checkContract, deriveAnchors, sha256, type AnchorSet } from './anchors';
import type { Figure, FigPart, Mover, Shape, SocketKind, Vec3 } from './types';
import { ProgramSchema } from '../program/schema';
import { PropsSchema, type Props } from '../props/schema';
import { anchorTraits, registerModelProps } from '../props/figureProps';

/** The model format's version; a body written in another is refused. */
/** Words a model writes for a part kind that are not on the list, and the kind each means. */
const KIND_SYNONYMS: Readonly<Record<string, PartKind>> = {
  deck: 'stand', platform: 'stand', footrest: 'stand', footboard: 'stand', board: 'stand',
  saddle: 'seat', bench: 'seat', chair: 'seat', cushion: 'seat',
  handlebar: 'handle', handlebars: 'handle', grip: 'handle', bar: 'handle', steering: 'handle', steering_wheel: 'handle',
  light: 'lamp', headlight: 'lamp', bulb: 'lamp', lantern: 'lamp',
  tire: 'wheel', tyre: 'wheel', caster: 'wheel', roller: 'wheel',
  frame: 'body', chassis: 'body', hull: 'body', shell_body: 'body', housing: 'body', casing: 'body', cabin: 'body',
  column: 'post', pole: 'post', stem: 'post', mast: 'post', shaft: 'post', stick: 'post',
  hole: 'opening', slot: 'opening', mouth_opening: 'opening',
  display: 'screen', monitor: 'screen',
  antler: 'horn', tusk: 'horn',
  leg: 'leg_struct', foot_struct: 'leg_struct',
  ornament: 'deco', decoration: 'deco', trim: 'deco', axle: 'deco', hub: 'deco', fender: 'deco', bolt: 'deco', stripe: 'deco', detail: 'deco', accent: 'deco', motor: 'deco', battery: 'deco', panel: 'deco',
};

/** A written kind as one of the list: itself, its synonym, or none. */
function partKindOf(k: unknown): PartKind | undefined {
  if (typeof k !== 'string') return undefined;
  const w = k.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if ((PART_KINDS as readonly string[]).includes(w)) return w as PartKind;
  return KIND_SYNONYMS[w] ?? KIND_SYNONYMS[w.replace(/s$/, '')];
}

export const MODEL_VERSION = 1;

const num = (lo: number, hi: number) => z.number().min(lo).max(hi);
/** A size in units of h. */
const SizeH = z.tuple([num(0.001, 2), num(0.001, 2), num(0.001, 2)]);
/** A point in figure space, units of h, never below the ground. */
const AtH = z.tuple([num(-2, 2), num(0, 2), num(-2, 2)]);
/** A vector in units of h. */
const Vec3H = z.tuple([num(-2, 2), num(-2, 2), num(-2, 2)]);
const Vec3Deg = z.tuple([num(-360, 360), num(-360, 360), num(-360, 360)]);
const isColor = (c: string) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c) || c.toLowerCase() in C;
/** Colour words a model writes that are not names here, and the name each is nearest. */
const COLOR_SYNONYMS: Readonly<Record<string, string>> = {
  grey: 'gray', darkgrey: 'darkgray', beige: 'tan', khaki: 'tan', sand: 'tan', fawn: 'tan', ivory: 'cream', bone: 'cream', offwhite: 'cream',
  maroon: 'red', crimson: 'red', scarlet: 'red', pink: 'red', purple: 'navy', violet: 'navy', teal: 'green', olive: 'green', lime: 'green',
  chestnut: 'brown', chocolate: 'brown', tawny: 'brown', hazel: 'brown', copper: 'brass', bronze: 'brass', charcoal: 'darkgray', chrome: 'silver', iron: 'steel',
};

/**
 * A written colour as one this builder draws: itself, its synonym, a known name inside it ("lightbrown" → brown,
 * "antlerbone" → cream), else a mid gray. A real model names colours freely; a wrong shade is better than no model.
 */
function colorOf(c: unknown): unknown {
  if (typeof c !== 'string') return c;
  if (isColor(c)) return c;
  const w = c.toLowerCase().replace(/[^a-z]/g, '');
  if (COLOR_SYNONYMS[w]) return COLOR_SYNONYMS[w];
  const names = [...Object.keys(C), ...Object.keys(COLOR_SYNONYMS)].filter((n) => n.length > 2 && w.includes(n)).sort((a, b) => b.length - a.length);
  if (names.length) return COLOR_SYNONYMS[names[0]] ?? names[0];
  return 'gray';
}
const ColorSchema = z.preprocess(colorOf, z.string().max(24).refine(isColor, 'a colour: #rrggbb or a colour name (white, red, darkgray, wood, metal...)'));

export const MODEL_SHAPES = ['box', 'cyl', 'ball', 'cone', 'capsule', 'torus', 'wedge'] as const;
export type ModelShape = (typeof MODEL_SHAPES)[number];

export const ModelPartSchema = z
  .object({
    shape: z.enum(MODEL_SHAPES),
    /** Full extents along the part's own x, y, z (cyl, cone: [diameter, height, depth]; capsule: a rod along y;
     *  torus: a ring in the x-y plane, [outer diameter, outer diameter, thickness]). Units of h. */
    size: SizeH,
    /** The solid's centre, figure space, units of h (also under a parent). */
    at: AtH,
    /** Where it turns, figure space, units of h; default its centre. A swing's pivot must be on an edge. */
    pivot: AtH.optional(),
    name: z.string().regex(/^[a-z][A-Za-z0-9]{0,23}$/, 'a name: a lowercase letter, then letters and digits (wheelL, lid, deck)'),
    /** One of the closed list. A real model strays from it now and then ("deck", "axle"): a near word maps to its
     *  kind, and any other is dropped (the part is then only a shape; the class check asks for what is missing). */
    kind: z.preprocess(partKindOf, z.enum(PART_KINDS as unknown as [PartKind, ...PartKind[]]).optional()),
    /** A part named before this one (or a kit joint: hips, torso, head, body, neck...) it rides on. */
    parent: z.string().max(24).optional(),
    /** Turns the solid about its centre, degrees. */
    rot: Vec3Deg.optional(),
    color: ColorSchema,
    mover: z
      .object({
        kind: z.enum(['swing', 'spin', 'slide', 'light']),
        axis: z.enum(['x', 'y', 'z']).optional(),
        /** Degrees for swing; degrees a second for spin; units of h for slide (deviation from §4.6's fraction of
         *  the housing: the figure's slide is in metres, so h is the one scale). */
        amount: num(-1080, 1080).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ModelPart = z.infer<typeof ModelPartSchema>;

/** Declared anchors are author sockets, so only the socket kinds can be declared (§1.2); every other anchor type is
 *  derived from part kinds and movers (a stand from a `stand`-kind part, a hinge from a swing). */
export const DECLARED_ANCHOR_TYPES = ['slot', 'inside', 'top', 'seat', 'hand', 'hook', 'mouth'] as const satisfies readonly SocketKind[];
export const ModelAnchorSchema = z
  .object({
    type: z.enum(DECLARED_ANCHOR_TYPES),
    /** The host part ('' = the root). */
    on: z.string().max(24),
    /** The spot, figure space, units of h. */
    at: Vec3H,
    /** Opening or surface extent, units of h: [across, along, depth]; its larger of across and along is the
     *  socket's size (sockets carry one number). */
    ext: Vec3H.optional(),
  })
  .strict();
export type ModelAnchor = z.infer<typeof ModelAnchorSchema>;

/** The props the model states. Its size class always comes from its shape, so it is not asked for (§2.2). */
export const ModelPropsSchema = PropsSchema.omit({ size: true, conf: true });
export type ModelProps = z.infer<typeof ModelPropsSchema>;

/* ----- kit options (§4.6 'kit': person() and quadruped() options as flat scalars) ----- */

const HAIR: readonly HairStyle[] = ['short', 'long', 'ponytail', 'pigtails', 'bun', 'bald', 'spiky', 'none'];
export const BipedKitSchema = z
  .object({
    skin: ColorSchema,
    hair: ColorSchema,
    hairStyle: z.enum(HAIR as unknown as [HairStyle, ...HairStyle[]]),
    shirt: ColorSchema,
    pants: ColorSchema,
    shoes: ColorSchema,
    eyes: ColorSchema,
    skirt: ColorSchema,
    legs: ColorSchema,
    longSleeves: z.boolean(),
    headScale: num(0.7, 1.5),
    build: num(0.6, 1.8),
    blush: ColorSchema,
    beard: ColorSchema,
    glasses: ColorSchema,
  })
  .partial()
  .strict();
/** Quadruped proportions in units of h (the kit's vectors spelled as scalars). */
export const QuadKitSchema = z
  .object({
    color: ColorSchema,
    bodyLen: num(0.05, 3),
    bodyH: num(0.05, 2),
    bodyW: num(0.05, 2),
    bodyShape: z.enum(['capsule', 'ball', 'box']),
    legL: num(0.02, 1.5),
    legW: num(0.01, 0.6),
    hoof: ColorSchema,
    hoofH: num(0.005, 0.3),
    neckL: num(0, 1.5),
    neckLean: num(-10, 90),
    neckW: num(0.01, 1),
    headLen: num(0.03, 1),
    headH: num(0.03, 1),
    headW: num(0.03, 1),
    snoutLen: num(0.01, 1),
    snoutH: num(0.01, 1),
    snoutW: num(0.01, 1),
    snoutColor: ColorSchema,
    snoutShape: z.enum(['ball', 'box', 'cyl']),
    nose: ColorSchema,
    ears: z.enum(['floppy', 'pointy', 'long', 'side']),
    earSize: num(0.01, 1),
    earColor: ColorSchema,
    tail: z.enum(['long', 'curl', 'tuft', 'stub', 'fluffy']),
    tailColor: ColorSchema,
    tailAngle: num(0, 180),
    belly: ColorSchema,
    legColor: ColorSchema,
    headColor: ColorSchema,
  })
  .partial()
  .strict();

export const ModelSchema = z
  .object({
    v: z.literal(MODEL_VERSION),
    word: z.string().min(1).max(60),
    /** Real height in metres. */
    h: num(0.01, 60),
    rig: z.enum(['prop', 'biped', 'quad']),
    /** person() or quadruped() options (rig biped or quad); none for props. */
    kit: z.record(z.string().max(24), z.union([z.number(), z.string().max(24), z.boolean()])).optional(),
    /** Props: the whole model. Bipeds and quads: extras on the kit body (a hat, a saddle, antlers). */
    parts: z.array(ModelPartSchema).max(40),
    /** Anchors the derivers cannot find (§1.3), as author sockets. */
    anchors: z.array(ModelAnchorSchema).max(16).optional(),
    props: ModelPropsSchema,
    /** Up to two `thing` click programs (§4.6). */
    acts: z.array(ProgramSchema).max(2).optional(),
  })
  .strict()
  .superRefine((mo, ctx) => {
    if (mo.rig === 'prop') {
      if (mo.kit && Object.keys(mo.kit).length) ctx.addIssue({ code: 'custom', path: ['kit'], message: 'a prop has no kit options (give its parts)' });
      if (!mo.parts.length) ctx.addIssue({ code: 'custom', path: ['parts'], message: 'a prop needs at least one part' });
      return;
    }
    const r = (mo.rig === 'biped' ? BipedKitSchema : QuadKitSchema).safeParse(mo.kit ?? {});
    if (!r.success) for (const i of r.error.issues) ctx.addIssue({ code: 'custom', path: ['kit', ...i.path.map(String)], message: i.message });
  });
export type Model = z.infer<typeof ModelSchema>;

/** The key a model is registered under: its word, lowercase, without a leading article. */
export function modelKey(word: string): string {
  return word.toLowerCase().trim().replace(/\s+/g, ' ').replace(/^(a|an|the)\s+/, '');
}

/** A model's hash: SHA-256 of its canonical JSON, the first 16 hex digits (design §4.3). */
export function modelHash(model: Model): string {
  return sha256(canonicalJson(model)).slice(0, 16);
}

/** A model that cannot be built at all (a parent named before it exists, two parts with one name). */
export class ModelError extends Error {}

/* ----- building ----- */

const BIPED_DEFAULTS = { skin: '#f0c39f', hair: '#5a3a22', hairStyle: 'short' as HairStyle, shirt: '#4f8fd6', pants: '#3d4f7a', shoes: '#5a3a22' };

function bipedOpts(kit: Record<string, unknown>, h: number): PersonOpts {
  const k = BipedKitSchema.parse(kit);
  return { ...BIPED_DEFAULTS, ...k, height: h };
}

function quadOpts(kit: Record<string, unknown>, h: number): QuadOpts {
  const k = QuadKitSchema.parse(kit);
  // a mid-sized dog's proportions, in units of its height, for whatever the model leaves out
  const L = (v: number | undefined, d: number) => (v ?? d) * h;
  const o: QuadOpts = {
    color: k.color ?? '#b08a5a',
    body: [L(k.bodyLen, 0.95), L(k.bodyH, 0.46), L(k.bodyW, 0.4)],
    bodyShape: k.bodyShape,
    legL: L(k.legL, 0.33),
    legW: L(k.legW, 0.14),
    hoof: k.hoof,
    hoofH: k.hoofH !== undefined ? k.hoofH * h : undefined,
    neckL: L(k.neckL, 0.17),
    neckLean: k.neckLean ?? 30,
    neckW: k.neckW !== undefined ? k.neckW * h : undefined,
    head: [L(k.headLen, 0.42), L(k.headH, 0.36), L(k.headW, 0.35)],
    snout: { len: L(k.snoutLen, 0.2), h: L(k.snoutH, 0.16), w: L(k.snoutW, 0.19), color: k.snoutColor, shape: k.snoutShape },
    nose: k.nose,
    ears: k.ears ?? 'pointy',
    earSize: L(k.earSize, 0.22),
    earColor: k.earColor,
    tail: k.tail ?? 'long',
    tailColor: k.tailColor,
    tailAngle: k.tailAngle,
    belly: k.belly,
    legColor: k.legColor,
    headColor: k.headColor,
  };
  for (const key of Object.keys(o) as Array<keyof QuadOpts>) if (o[key] === undefined) delete o[key];
  return o;
}

const SHAPE: Record<ModelShape, { shape: Shape; opts: PartOpts }> = {
  box: { shape: 'box', opts: { round: 0.25 } },
  cyl: { shape: 'cyl', opts: {} },
  ball: { shape: 'ball', opts: {} },
  cone: { shape: 'cyl', opts: { taper: 0 } },
  capsule: { shape: 'capsule', opts: {} },
  torus: { shape: 'torus', opts: { tube: 0.25 } },
  wedge: { shape: 'wedge', opts: {} },
};

const scale3 = (v: readonly number[], h: number): Vec3 => [v[0] * h, v[1] * h, v[2] * h];

function moverOf(mv: NonNullable<ModelPart['mover']>, h: number): Mover {
  const out: Mover = { kind: mv.kind };
  if (mv.axis) out.axis = mv.axis;
  if (mv.amount !== undefined) out.amount = mv.kind === 'slide' ? mv.amount * h : mv.amount;
  return out;
}

/** The kit body a creature model starts from (null for a prop). */
function kitBody(model: Model, key: string): Figure | null {
  if (model.rig === 'biped') return person(key, bipedOpts(model.kit ?? {}, model.h));
  if (model.rig === 'quad') return quadruped(key, quadOpts(model.kit ?? {}, model.h));
  return null;
}

/**
 * Build a model into a figure with the catalog's builder, without registering it: a prop part by part with
 * `m(word)` … `done()`; a creature with its kit, the model's parts added through the kit's `extras` (placed by the
 * same builder, so a part can hang from a kit joint). Throws a ModelError when it cannot be built.
 */
export function buildModel(model: Model): Figure {
  const key = modelKey(model.word);
  const h = model.h;
  const base = kitBody(model, key);
  const b = m(key, { rig: model.rig === 'prop' ? 'prop' : model.rig, view: model.rig === 'quad' ? 'side' : 'front' });
  // a creature's extras are placed against the kit body, so their parents can be its joints
  if (base) for (const p of base.parts) b.parts.add(p);
  const names = new Set(b.parts.list.map((p) => p.name));
  for (const [i, p] of model.parts.entries()) {
    if (names.has(p.name)) throw new ModelError(`parts[${i}] "${p.name}": ${base?.parts.some((q) => q.name === p.name) ? 'the kit body already has a part of that name' : 'two parts have that name'}`);
    if (p.parent && !names.has(p.parent)) throw new ModelError(`parts[${i}] "${p.name}": its parent "${p.parent}" is not a part named before it${base ? ' nor a kit joint' : ''}`);
    names.add(p.name);
    const s = SHAPE[p.shape];
    const o: PartOpts = { ...s.opts, name: p.name, color: p.color };
    if (p.parent) o.parent = p.parent;
    if (p.pivot) o.pivot = scale3(p.pivot, h);
    if (p.rot) o.rot = [...p.rot] as Vec3;
    if (p.kind) o.kind = p.kind;
    if (p.mover) o.mover = moverOf(p.mover, h);
    try {
      b.part(s.shape, scale3(p.size, h), scale3(p.at, h), o);
    } catch (e) {
      throw new ModelError(`parts[${i}] "${p.name}": ${(e as Error).message}`);
    }
  }
  let fig: Figure;
  if (!base) fig = b.done();
  else {
    const extras: FigPart[] = b.parts.list.slice(base.parts.length);
    const add = (q: { add(p: FigPart): unknown }) => extras.forEach((p) => q.add(p));
    fig = model.rig === 'biped' ? person(key, { ...bipedOpts(model.kit ?? {}, h), extras: add }) : quadruped(key, { ...quadOpts(model.kit ?? {}, h), extras: add });
  }
  if (model.anchors?.length) {
    const count = new Map<string, number>();
    const list = model.anchors.map((a, i) => {
      if (a.on && !fig.parts.some((p) => p.name === a.on)) throw new ModelError(`anchors[${i}] (${a.type}): its host "${a.on}" is not a part`);
      const n = (count.get(a.type) ?? 0) + 1;
      count.set(a.type, n);
      const size = a.ext ? Math.max(Math.abs(a.ext[0]), Math.abs(a.ext[1])) * h : undefined;
      return { name: n > 1 ? `${a.type}${n}` : a.type, kind: a.type, at: scale3(a.at, h), ...(a.on ? { part: a.on } : {}), ...(size ? { size } : {}) };
    });
    fig = withSockets(fig, list);
  }
  if (model.acts?.length) {
    try {
      fig = withProgram(fig, { click: model.acts });
    } catch (e) {
      throw new ModelError((e as Error).message);
    }
  }
  return fig;
}

const generated = new Set<string>();
/** Whether a word's figure in this process is a generated model (not the catalog's). */
export function isGeneratedWord(word: string): boolean {
  return generated.has(word);
}

/** A compiled, registered model: its figure under its word, and the anchors every engine derives for it. */
export interface CompiledModel {
  word: string;
  hash: string;
  fig: Figure;
  anchors: AnchorSet;
}

/**
 * Build a model and register it under its word, for everyone in this process: its props (so its anchors and
 * classes follow them, §2.2), then its figure (pieces taken off an older model of the word go with it). The same
 * model gives the same figure, hash and anchors on every machine.
 */
export function compileModel(model: Model): CompiledModel {
  const fig = buildModel(model);
  const word = fig.key;
  generated.add(word);
  registerModelProps(word, model.props);
  registerFigure(fig);
  return { word, hash: modelHash(model), fig, anchors: anchorsOf(fig) };
}

/** A model on the wire (design §4.8): the stream's `{t: 'model'}` event, `GET /api/models/:word`, a world's load. */
export interface ModelDelivery {
  word: string;
  hash: string;
  body: Model;
  /** The anchors the server derived; a receiving engine derives the same (a different hash is version skew). */
  anchors: AnchorSet;
}

/** The hash each word's registered model has, in this process. */
const received = new Map<string, string>();

/**
 * Take a delivered model: parse it strictly, build and register it under its word (once per hash), before anything
 * binds to or spawns it. Returns the compiled model, or null (with a console warning) when it does not parse or
 * build here. A different anchor hash than the server's is warned about, not refused.
 */
export function receiveModel(d: ModelDelivery): CompiledModel | null {
  const r = ModelSchema.safeParse(d.body);
  if (!r.success) {
    console.warn(`[model] ${d.word}: does not parse here: ${r.error.issues[0]?.path.join('.')} ${r.error.issues[0]?.message}`);
    return null;
  }
  if (received.get(modelKey(r.data.word)) === d.hash) {
    const fig = getFigure(modelKey(r.data.word));
    if (fig) return { word: fig.key, hash: d.hash, fig, anchors: anchorsOf(fig) };
  }
  let c: CompiledModel;
  try {
    c = compileModel(r.data);
  } catch (e) {
    console.warn(`[model] ${d.word}: does not build here: ${(e as Error).message}`);
    return null;
  }
  received.set(c.word, d.hash);
  if (c.hash !== d.hash) console.warn(`[model] ${d.word}: body hash ${c.hash} is not the server's ${d.hash}`);
  if (d.anchors?.hash && c.anchors.hash !== d.anchors.hash) console.warn(`[model] ${d.word}: anchors ${c.anchors.hash} differ from the server's ${d.anchors.hash}`);
  return c;
}

/** The props a model's flags give the anchor derivers (its stated props are whole, like the batch's, §2.2). */
export function modelTraits(model: Model) {
  return anchorTraits(model.props as Pick<Props, 'flags'>);
}

/* ----- checks (§4.6) ----- */

export interface ModelCheck {
  ok: boolean;
  /** What is wrong, in the model's own terms (part names, units of h), for the repair turn. */
  problems: string[];
  fig?: Figure;
  anchors?: AnchorSet;
  hash: string;
}

/** How far apart two boxes are (0 when they touch or overlap). */
function boxGap(a: Box, b: Box): number {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const g = Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i]);
    s += g * g;
  }
  return Math.sqrt(s);
}
const r2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: readonly number[]) => `[${v.map(r2).join(', ')}]`;

/** Canonical anchor names (§1.2): a body point, or type + side + ordinal from 2. */
const CANONICAL = new RegExp(`^(${[...ANCHOR_TYPES, 'brow', 'temple', 'chin'].join('|')})(L|R)?([2-9]|[1-9]\\d+)?$`);

/** Why a contract need is missing, told as what to change in the model. */
const CONTRACT_HINT: Record<string, string> = {
  'a seat or a stand': 'give the part a rider stands on kind "stand", or a seat part kind "seat"',
  'a seat': 'give the seat part kind "seat", or declare a seat anchor',
  'a hinge or slider': 'give the door, lid or drawer a swing or slide mover',
  'inside or a rim': 'give the hollow part kind "opening", or declare an inside anchor',
  'a grip (a handle, else its centre)': 'give it a part of kind "handle"',
  'a slider, button or knob': 'give it a lever with a slide mover, or a part of kind "button" or "knob"',
};

/**
 * Mend what an answer cannot know: where the builder puts a kit's joints. An extra hung on a kit joint (antlers on a
 * quadruped's head) that floats is slid, with the extras under it, the shortest way until it touches. Its own parts'
 * places are the answer's, so a gap between them is still a fault. Returns the raw answer, mended where it could be.
 */
export function mendModel(raw: unknown): unknown {
  return mendHeight(mendFloating(raw));
}

/**
 * A model's places are in units of its stated height h, so a kit that comes out taller or shorter than h (a quadruped
 * whose head and antlers stand over its body) is the right shape at the wrong size: h is set so the parts' top is the
 * height the answer meant. Only a model whose top is within 0.5-2 h is mended (the check's range); one further off is
 * still a fault.
 */
const HEIGHT_RANGE = [0.5, 2] as const;

function mendHeight(raw: unknown): unknown {
  const parsed = ModelSchema.safeParse(raw);
  if (!parsed.success) return raw;
  let ratio: number;
  try {
    ratio = buildModel(parsed.data).heightM / parsed.data.h;
  } catch {
    return raw;
  }
  if (!(ratio >= HEIGHT_RANGE[0] && ratio <= HEIGHT_RANGE[1]) || Math.abs(ratio - 1) <= 0.4) return raw;
  const out = structuredClone(raw) as { h: number };
  out.h = Math.round((parsed.data.h / ratio) * 1000) / 1000;
  return ModelSchema.safeParse(out).success ? out : raw;
}

function mendFloating(raw: unknown): unknown {
  const parsed = ModelSchema.safeParse(raw);
  if (!parsed.success) return raw;
  const model = parsed.data;
  let g: ReturnType<typeof restGeometry>;
  try {
    g = restGeometry(buildModel(model));
  } catch {
    return raw;
  }
  const own = new Set(model.parts.map((p) => p.name));
  const shift = new Map<string, Vec3>();
  for (const p of model.parts) {
    if (!p.parent || own.has(p.parent)) continue;
    const a = g.world.get(p.name);
    const b = g.world.get(p.parent);
    if (!a || !b || boxGap(a, b) <= 0.01 * model.h) continue;
    const d: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      if (a.min[i] > b.max[i]) d[i] = b.max[i] - a.min[i];
      else if (a.max[i] < b.min[i]) d[i] = b.min[i] - a.max[i];
    }
    shift.set(p.name, d.map((v) => v / model.h) as Vec3);
  }
  if (!shift.size) return raw;
  // an extra's own children move with it
  const parentOf = new Map(model.parts.map((p) => [p.name, p.parent]));
  const moveOf = (name: string): Vec3 | undefined => {
    for (let n: string | undefined = name; n && own.has(n); n = parentOf.get(n)) if (shift.has(n)) return shift.get(n);
    return undefined;
  };
  const out = structuredClone(raw) as { parts: Array<Record<string, unknown>> };
  for (const rp of out.parts) {
    const d = moveOf(rp.name as string);
    if (!d) continue;
    for (const k of ['at', 'pivot'] as const) if (Array.isArray(rp[k])) rp[k] = (rp[k] as number[]).map((v, i) => v + d[i]);
  }
  return out;
}

/**
 * The model job's shape checks (§4.6): it parses and builds; at most 40 parts (the schema); every part within 2%
 * of h of its parent's box, and the whole thing one piece; its height within ±40% of h; every swing's pivot on an
 * edge of its part's box; the class contract its rig and props put it in (§1.4); declared anchors within 0.25 host
 * sizes of their host; every anchor named canonically. Shared-verb simulation is the server's (model-lab.ts).
 */
export function checkModel(raw: unknown): ModelCheck {
  const parsed = ModelSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, hash: '', problems: parsed.error.issues.slice(0, 12).map((i) => `schema: ${i.path.join('.') || '(model)'}: ${i.message}`) };
  const model = parsed.data;
  const hash = modelHash(model);
  const problems: string[] = [];
  let fig: Figure;
  try {
    fig = buildModel(model);
  } catch (e) {
    return { ok: false, hash, problems: [`build: ${(e as Error).message}`] };
  }
  const h = model.h;
  const tol = 0.02 * h;
  const g = restGeometry(fig);
  const own = new Set(model.parts.map((p) => p.name));

  // the top near y 1: within 0.5-2 h (mendModel sets h to the top when it is more than 40% off, so the real size holds)
  const ratio = fig.heightM / h;
  if (ratio < HEIGHT_RANGE[0] || ratio > HEIGHT_RANGE[1]) problems.push(`height: the parts reach ${r2(ratio)} h (${r2(fig.heightM)} m), but h is ${h} m: the top must be within ${HEIGHT_RANGE[0]}-${HEIGHT_RANGE[1]} h (the tallest part at about y 1)`);
  if (!(fig.halfW > 0 && fig.halfD > 0)) problems.push('size: the model has no width or depth');

  // connected: each part touches its parent, and everything is one piece (a kit body counts as one piece)
  const parts = fig.parts.filter((p) => p.scale !== 0);
  const idx = new Map(parts.map((p, i) => [p.name, i]));
  const up = parts.map((_, i) => i);
  const find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])));
  const join = (a: number, b: number) => (up[find(a)] = find(b));
  const kitParts = parts.filter((p) => !own.has(p.name));
  for (const p of kitParts.slice(1)) join(idx.get(p.name)!, idx.get(kitParts[0].name)!);
  for (const p of model.parts) {
    if (!p.parent) continue;
    const pb = g.world.get(p.parent)!;
    const gap = boxGap(g.world.get(p.name)!, pb);
    // (where the parent is, in the model's units: a kit joint's place is the builder's, so the answer cannot know it)
    const span = (k: 0 | 1 | 2) => `${'xyz'[k]} ${r2(pb.min[k] / h)} to ${r2(pb.max[k] / h)}`;
    if (gap > tol) problems.push(`connected: part "${p.name}" is ${r2(gap / h)} h from its parent "${p.parent}" (at most 0.02 h), which spans ${span(0)}, ${span(1)}, ${span(2)} (units of h): move it so it touches`);
  }
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) if (boxGap(g.world.get(parts[i].name)!, g.world.get(parts[j].name)!) <= tol) join(i, j);
  const sizes = new Map<number, number>();
  for (let i = 0; i < parts.length; i++) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
  const main = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0];
  for (let i = 0; i < parts.length; i++) {
    if (find(i) === main) continue;
    const name = parts[i].name;
    let near = Infinity;
    for (let j = 0; j < parts.length; j++) if (find(j) === main) near = Math.min(near, boxGap(g.world.get(name)!, g.world.get(parts[j].name)!));
    problems.push(`connected: part "${name}" floats free of the rest (${r2(near / h)} h from the nearest part, at most 0.02 h)`);
  }

  // swings turn about an edge of their part's box (a door about its side, a lid about its back)
  for (const p of fig.parts) {
    if (p.mover?.kind !== 'swing' || !own.has(p.name)) continue;
    const lb = g.local.get(p.name)!;
    const ax = { x: 0, y: 1, z: 2 }[p.mover.axis ?? 'x'];
    const s = boxSize(lb);
    const near = (i: number) => {
      const t = Math.max(tol, 0.2 * s[i]);
      return Math.abs(lb.min[i]) <= t || Math.abs(lb.max[i]) <= t;
    };
    const along = lb.min[ax] - tol <= 0 && 0 <= lb.max[ax] + tol;
    const others = [0, 1, 2].filter((i) => i !== ax);
    if (!along || !others.every(near)) {
      const mp = model.parts.find((q) => q.name === p.name)!;
      const c = boxCentre(g.world.get(p.name)!);
      problems.push(
        `pivot: part "${p.name}" swings about ${p.mover.axis ?? 'x'} at ${fmt((mp.pivot ?? mp.at) as number[])} h, which is not on an edge of its box (centre ${fmt(c.map((v) => v / h))} h, size ${fmt(boxSize(g.world.get(p.name)!).map((v) => v / h))} h): put the pivot on the hinge edge`,
      );
    }
  }

  // anchors as the catalog's are derived, with the props the model states
  const traits = modelTraits(model);
  let anchors: AnchorSet;
  try {
    anchors = deriveAnchors(fig, traits);
  } catch (e) {
    return { ok: false, hash, fig, problems: [...problems, `anchors: ${(e as Error).message}`] };
  }
  const contract = checkContract(fig, anchors, traits);
  for (const miss of contract.missing) problems.push(`contract: a ${miss.cls} needs ${miss.need}${CONTRACT_HINT[miss.need] ? `: ${CONTRACT_HINT[miss.need]}` : ''}`);

  // declared anchors sit on (or within a quarter of a size of) their host
  for (const [i, a] of (model.anchors ?? []).entries()) {
    const host = a.on ? g.world.get(a.on) : g.all;
    if (!host) continue;
    const P = scale3(a.at, h);
    const gap = boxGap({ min: P, max: P }, host);
    const hs = Math.max(...boxSize(host), 1e-6);
    if (gap > 0.25 * hs) problems.push(`anchor: anchors[${i}] (${a.type}) at ${fmt(a.at)} h is ${r2(gap / hs)} host sizes from "${a.on || 'the root'}" (at most 0.25)`);
  }
  const seen = new Set<string>();
  for (const a of anchors.list) {
    if (seen.has(a.name)) problems.push(`anchor: two anchors are named "${a.name}"`);
    seen.add(a.name);
    if (!CANONICAL.test(a.name)) problems.push(`anchor: "${a.name}" is not a canonical name`);
  }
  return { ok: problems.length === 0, problems, fig, anchors, hash };
}

/** Parse a model strictly (throws with the first issue). */
export function parseModel(raw: unknown): Model {
  return ModelSchema.parse(raw);
}

export type { Props };
