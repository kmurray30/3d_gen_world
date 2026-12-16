/**
 * The model job's prompt (design §4.6, §6.3): the LLM writes a model for a word the catalog has no figure for, as
 * JSON in the builder's own terms (src/shared/figure/model.ts), with one repair turn that shows it the checks'
 * report. Written in the style of the props batch's prompt (props-prompt.ts).
 */
import { KIND_FAMILIES } from '../../shared/figure/kinds';
import { DECLARED_ANCHOR_TYPES, MODEL_SHAPES, MODEL_VERSION, modelKey } from '../../shared/figure/model';
import { BECOMES, EVENTS, FLAGS, MATERIALS } from '../../shared/props/schema';
import { FLAG_HELP } from './props-prompt';

/** A worked example the prompt shows (tests check it passes the model checks). */
export const EXAMPLE_MODEL = {
  v: MODEL_VERSION,
  word: 'treasure chest',
  h: 0.5,
  rig: 'prop',
  parts: [
    { name: 'body', shape: 'box', size: [1.6, 0.72, 0.9], at: [0, 0.36, 0], color: 'wood', kind: 'body' },
    { name: 'band', shape: 'box', size: [1.64, 0.08, 0.94], at: [0, 0.6, 0], parent: 'body', color: 'brass', kind: 'deco' },
    { name: 'lid', shape: 'box', size: [1.62, 0.26, 0.92], at: [0, 0.85, 0], pivot: [0, 0.72, -0.46], color: 'darkwood', kind: 'lid', mover: { kind: 'swing', axis: 'x', amount: -100 } },
    { name: 'clasp', shape: 'box', size: [0.24, 0.12, 0.06], at: [0, 0.78, 0.48], parent: 'lid', color: 'brass', kind: 'handle' },
  ],
  anchors: [{ type: 'inside', on: 'body', at: [0, 0.4, 0], ext: [1.4, 0.8, 0.6] }],
  props: { mat: 'wood', parts: { band: 'metal', clasp: 'metal' }, flags: ['flammable', 'container', 'openable', 'sittable'] },
};

const KIND_LINES = Object.entries(KIND_FAMILIES).map(([fam, kinds]) => `    ${fam}: ${(kinds as readonly string[]).join(', ')}`);

/** The system prompt: the format, the conventions, the checks it must pass, one worked answer. */
export function modelSystem(): string {
  return [
    'You design 3D models of things for a small simulated toy world. Each model is a few simple solids (at most 40), written as JSON in the units of the thing\'s own height, which a builder turns into a figure that is drawn, animated and simulated.',
    '',
    'Answer with ONE JSON object, the model:',
    `{"v": ${MODEL_VERSION}, "word": "<the word, as given>", "h": <real height in metres>, "rig": "prop" | "biped" | "quad", "kit": {...} (creatures only), "parts": [...], "anchors": [...] (optional), "props": {...}}`,
    '',
    'Space and units. "h" is the real height of the thing in metres (a mug 0.1, a chair 0.9, a car 1.5, a horse 1.6). Every size and position is in units of h: the ground is y = 0 and the top of the thing is at about y = 1. +y is up, +z is the thing\'s front (it faces the viewer), +x is its left. Keep the thing centred on x = 0, z = 0.',
    '',
    'Parts (rig "prop": the whole thing; creatures: extras on the kit body such as a hat, a saddle, antlers). Each part:',
    `- "name": a lowercase letter then letters and digits, unique ("deck", "wheelL", "lid"); "shape": one of ${MODEL_SHAPES.join(', ')};`,
    '- "size": [x, y, z] full extents in units of h (box: width, height, depth; cyl and cone: [diameter, height, diameter], standing up; capsule: a rounded rod along y, [thickness, length, thickness]; ball: an ellipsoid; torus: a ring standing in the x-y plane, [outer diameter, outer diameter, thickness]; wedge: a triangular prism, triangle across x, ridge along z);',
    '- "at": [x, y, z], the centre of the solid in units of h, always in the thing\'s own space (also for a part with a parent); y is never below 0;',
    '- "rot" (optional): degrees [x, y, z] turning the solid about its centre (a wheel is a cyl turned [0, 0, 90] so its axle runs along x; a pole leaning is a capsule turned about z);',
    '- "color": "#rrggbb" or a colour name (white, black, gray, darkgray, red, orange, yellow, green, blue, navy, brown, tan, cream, silver, steel, metal, gold, brass, wood, darkwood, rubber, plastic, glass, paper, leather...);',
    '- "parent" (optional): the name of a part listed BEFORE it that it rides on (a wheel on its axle, a handle on a door). A creature\'s extras name a kit joint as parent (biped: hips, torso, head, armL, armR, handL, handR, legL, legR; quad: body, neck, head, legFL, legFR, legBL, legBR, tail). Every part must touch its parent\'s box (a gap of at most 0.02 h), and the whole thing must be one piece: no part floating free;',
    '- "kind" (optional, but give it for every part that matters): what the part is, from this closed list only (never a word of your own: when none fits, leave "kind" out):',
    ...KIND_LINES,
    '  Important kinds: "stand" is what a rider stands on (a scooter deck, a skateboard); "seat" what someone sits on; "wheel" a wheel (give it a spin mover); "handle" what a hand holds (a handlebar, a door knob, a mug handle); "door", "lid", "drawer", "flap" open (give them a swing or slide mover); "opening" a hole things go into; "lamp" a light; "button", "lever", "knob" controls.',
    '- "mover" (optional): something can operate it. {"kind": "swing", "axis": "x"|"y"|"z", "amount": degrees} turns it about "pivot" (a door about y, a lid about x; a negative amount turns the other way); {"kind": "spin", "axis": ..., "amount": degrees per second} keeps turning (wheels, fans, propellers; a wheel spins about its axle); {"kind": "slide", "axis": ..., "amount": distance in units of h} (a drawer slides along z); {"kind": "light"} glows when switched on.',
    '- "pivot" (optional): [x, y, z] in units of h, where it turns (default: its centre). A swing\'s pivot MUST be on an edge of its own box: a door\'s on its hinge side, a lid\'s on its back edge.',
    '',
    'Creatures. "rig": "biped" builds a person-shaped body from "kit" options (all optional): skin, hair, shirt, pants, shoes, eyes, skirt, legs, blush, beard, glasses (colours), hairStyle (short, long, ponytail, pigtails, bun, bald, spiky, none), longSleeves (true/false), headScale (0.7-1.5, children ~1.2), build (shoulders 0.6-1.8). Its height is h.',
    '"rig": "quad" builds a four-legged animal from "kit" options, lengths in units of h: bodyLen, bodyH, bodyW, bodyShape (capsule, ball, box), legL, legW, neckL, neckLean (degrees forward), neckW, headLen, headH, headW, snoutLen, snoutH, snoutW, snoutShape (ball, box, cyl), ears (floppy, pointy, long, side), earSize, tail (long, curl, tuft, stub, fluffy), tailAngle (0 up .. 180 down), and colours color, belly, hoof, hoofH (a length), nose, snoutColor, earColor, tailColor, legColor, headColor. The body is legL + bodyH tall, the head above the front. Then "parts" are only the extras (horns, antlers, a saddle), parented to kit joints.',
    'Birds, fish, bugs and snakes cannot be made: make the nearest prop or quad.',
    '',
    `Anchors (optional): only for places the builder cannot find from kinds: [{"type": one of ${DECLARED_ANCHOR_TYPES.join(', ')}, "on": the host part's name, "at": [x, y, z] in units of h, "ext": [across, along, depth] in units of h (optional)}]. An anchor must be on its host part (within a quarter of its size). Seats, stands, wheels, hinges, grips, lights and bodies come from kinds and movers by themselves.`,
    '',
    'Props, what the thing is made of and what it is:',
    `- "mat": the main material, one of ${MATERIALS.join(', ')} (creatures are flesh);`,
    '- "parts" (optional): {"<part name>": material} for parts of another material;',
    '- "flags": the flags true of the thing (at most 12), from:',
    ...FLAGS.map((f) => `    ${f}: ${FLAG_HELP[f]}`),
    `- "becomes" (optional): {${BECOMES.join(' | ')}: "<word>"}; "emits" (optional): [{"event": ${EVENTS.join(' | ')}, "at": "@slot" | "@emit" | "@base" | "@top" | "@inside", "when": optional, "temp": degrees C}] for heat or cold sources only; "mass" (optional) kg.`,
    '',
    'The model is checked, and must pass:',
    '- at most 40 parts; the top of the thing within 0.6-1.4 h (make it the height you said);',
    '- every part touches its parent, and the thing is one piece;',
    '- every swing\'s pivot is on an edge of its part;',
    '- what it is decides what it must have: something rideable that is not alive needs a "stand" or "seat" part; something sittable a seat; something openable a door, lid or drawer with a mover, and a handle on it or its free edge; a container an "opening" part or an inside anchor; a creature its kit body; something electric with a slot a lever, button or knob.',
    '',
    'Example, "treasure chest":',
    JSON.stringify(EXAMPLE_MODEL),
    '',
    'Think about the real thing: its real height, its few main pieces, what moves. Use simple solids, accurate proportions, real colours. Answer with the JSON object only.',
  ].join('\n');
}

/** The request for one word (the command it came from, for context). */
export function modelUser(word: string, command?: string): string {
  return [`Write the model for "${modelKey(word)}".`, command ? `It was asked for in: "${command.slice(0, 200)}".` : '', 'Answer with the JSON object only.'].filter(Boolean).join('\n');
}

/** The repair turn: what the checks found, to fix in a whole new answer. */
export function modelRepair(problems: readonly string[]): string {
  return ['Your model failed these checks:', ...problems.slice(0, 20).map((p) => `- ${p}`), '', 'Fix every one and answer with the whole corrected model as one JSON object.'].join('\n');
}

/**
 * Read an answer: JSON, unwrapped once if the model wrapped it ({"model": {...}}), with what a model often writes
 * loosely mended (a missing version, the word's spelling, colour names with spaces or capitals). The result still goes through
 * the strict schema in the checks.
 */
export function readModelAnswer(text: string, word: string): { raw: unknown; error?: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { raw: null, error: `not JSON: ${(e as Error).message}` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { raw: null, error: 'not a JSON object' };
  let o = raw as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1 && o[keys[0]] && typeof o[keys[0]] === 'object' && 'parts' in (o[keys[0]] as object)) o = o[keys[0]] as Record<string, unknown>;
  if (!('parts' in o)) return { raw: null, error: typeof o.error === 'string' ? o.error : 'no "parts" in the answer' };
  o = { ...o };
  o.v ??= MODEL_VERSION;
  // the model is the word asked for, whatever spelling it wrote
  o.word = modelKey(word);
  const colour = (c: unknown) => (typeof c === 'string' && !c.startsWith('#') ? c.toLowerCase().replace(/[\s_-]+/g, '') : c);
  if (Array.isArray(o.parts)) o.parts = o.parts.map((p) => (p && typeof p === 'object' ? { ...(p as object), color: colour((p as Record<string, unknown>).color) } : p));
  return { raw: o };
}
