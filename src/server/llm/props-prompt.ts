/**
 * The props batch's prompt (design §2.2 step 2): fifty words a request, each with its size, rig, part kinds,
 * named parts and anchor names, answered as props JSON (material, per-part materials, flags, unit, becomes,
 * emits). The size class comes from the shape and the mass from the default rule, so the model is not asked for
 * them. Two passes (the second in reverse order) are compared field by field; words they disagree on go to a
 * third, tie-break pass that sees both answers. scripts/gen-props.ts runs it.
 */
import { z } from 'zod';
import { getFigure } from '../../shared/figure/items';
import { AUTO_NAME, partKinds } from '../../shared/figure/kinds';
import { anchorsOf } from '../../shared/figure/anchors';
import { ruleFacts } from '../../shared/props/infer';
import { BECOMES, EVENTS, EmitSchema, FLAGS, MATERIALS, sortFlags, type Emit, type Flag } from '../../shared/props/schema';

/** What the model is told about one word. */
export interface PropsItem {
  word: string;
  size: string;
  /** Rest box, metres: width, height, depth. */
  box: [number, number, number];
  rig: string;
  /** Named parts with their kinds (`slot_plate:opening`), auto-named parts as kind counts (`wheel x4`). */
  parts: string[];
  /** Parts that may be one serving or unit (named parts, pieces). */
  units: string[];
  /** Anchor names, grouped by type (`slot x2`, `slider`, `grip`). */
  anchors: string[];
}

export function propsItem(word: string): PropsItem | null {
  const fig = getFigure(word);
  if (!fig) return null;
  const facts = ruleFacts(fig);
  const kinds = partKinds(fig);
  const named: string[] = [];
  const counts = new Map<string, number>();
  const units: string[] = [];
  for (const p of fig.parts) {
    if (p.scale === 0 || p.only === 'paper') continue;
    const k = kinds.get(p.name)?.kind;
    if (!AUTO_NAME.test(p.name)) {
      named.push(k ? `${p.name}:${k}` : p.name);
      // a unit is a piece, a food part or a part standing on its own (the phone on its stand)
      if (!p.parent || p.piece || k === 'food' || k === 'piece') units.push(p.name);
    } else if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const [k, n] of [...counts].sort()) named.push(n > 1 ? `${k} x${n}` : k);
  const types = new Map<string, number>();
  for (const a of anchorsOf(fig).list) types.set(a.type, (types.get(a.type) ?? 0) + 1);
  const anchors = [...types].map(([t, n]) => (n > 1 ? `${t} x${n}` : t));
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { word, size: facts.props.size, box: [r(facts.box[0]), r(facts.box[1]), r(facts.box[2])], rig: fig.rig, parts: named.slice(0, 40), units: [...new Set(units)].slice(0, 12), anchors };
}

/** What the model answers for a word: props without size, mass and conf. */
export const LlmPropsSchema = z
  .object({
    mat: z.enum(MATERIALS),
    parts: z.record(z.string().max(40), z.enum(MATERIALS)).optional(),
    flags: z.array(z.enum(FLAGS)).max(12),
    unit: z.string().max(40).optional(),
    becomes: z.partialRecord(z.enum(BECOMES), z.string().max(60)).optional(),
    emits: z.array(EmitSchema).max(4).optional(),
  })
  .strict();
export type LlmProps = z.infer<typeof LlmPropsSchema>;

export const FLAG_HELP: Record<Flag, string> = {
  flammable: 'catches fire and burns (wood, paper, cloth, dry plants, wax)',
  meltable: 'melts when heated (wax, ice, snow, chocolate, cheese, butter, thin plastic)',
  toastable: 'browns into toast in a toaster (bread, bagels, waffles)',
  edible: 'people or animals eat it',
  drinkable: 'people drink it',
  conductive: 'conducts electricity and heat (metal)',
  magnetic: 'a magnet pulls it (iron or steel)',
  breakable: 'shatters or snaps when dropped or hit (glass, ceramic, eggs)',
  liquid: 'is a liquid',
  alive: 'an animal or a person, bugs included; not plants, toys, dolls or statues',
  container: 'holds other things in it (a cup, a bucket, a box, a fridge)',
  openable: 'has a door, lid, drawer, flap or zip that opens (a car, a laptop, a jacket with a zip)',
  sittable: 'people sit on it as a seat (a chair, a bench, a sofa, a flat-topped rock)',
  holdable: 'an object one person picks up and carries in their hands (never a person or an animal)',
  wearable: 'is worn on the body (clothes, hats, shoes, jewellery)',
  rideable: 'a person rides on or in it (a vehicle, a horse, a skateboard)',
  rollable: 'rolls along the ground by itself when pushed (a ball)',
  floats: 'floats on water',
  electric: 'runs on electricity or batteries',
  magnet: 'is itself a magnet',
  sharp: 'cuts or pierces (a blade, a point)',
  soft: 'squashy or cushioned',
  throwable: 'made to be thrown, or easily thrown (a ball, a snowball, a stone)',
  climbable: 'people climb up it (a tree, a ladder, a wall, a big rock)',
  pourable: 'can be poured',
  hot: 'is hot by itself (a flame, a stove that is lit)',
  cold: 'is cold by itself (ice, snow)',
  bursts: 'sealed food that explodes when heated through, as in a microwave (an egg, a sausage, a potato)',
  pops: 'kernels that pop when heated (popcorn)',
  puffs: 'swells up when heated (a marshmallow)',
};

/** The system prompt: the schema, what each field means, two worked answers. */
export function propsSystem(setWords: readonly string[]): string {
  return [
    'You give physical properties ("props") of things in a small simulated toy world, for a physics and reactions engine.',
    'Each thing is a code-drawn 3D figure. For each word you get: its size class (tiny < 0.1 m, small < 0.5 m, medium < 1.5 m, large < 5 m, huge), its box in metres (width x height x depth), its rig (prop = an object; biped, quad, bird, bug, fish, snake, dragon = a creature body), its parts (named parts as name:kind, unnamed parts as kind counts), candidate unit parts, and its anchors (the places the engine knows: slot, inside, pocket, mouth, top, seat, stand, hinge, slider, spinner, light, grip, emit, hand, foot...).',
    '',
    'Answer with one JSON object: {"<word>": {props}, ...} with every word given, spelled exactly as given. Props fields:',
    `- "mat": the main material, one of ${MATERIALS.join(', ')}. Creatures are flesh; living plants are plant; food is food; a phone or camera is electronic.`,
    '- "parts" (optional): {"<named part>": material} only for listed named parts made of a different material than "mat" (a toaster\'s plastic lever knob; a lamp\'s glass bulb). Use only part names from the list and only the materials above (hair and feathers are flesh; a flame is no material: leave it out).',
    '- "flags": the flags that are true of the thing (at most 12), from this list:',
    ...FLAGS.map((f) => `    ${f}: ${FLAG_HELP[f]}`),
    '- "unit" (optional): the name of one listed part that is ONE serving or unit you could take off and use on its own: a slice of a cheese wedge, a sheet of a stack of paper, a slice of a melon, the phone off its stand. Omit it for almost everything: never a structural or working part (a body, a leg, a door, a drawer, a seat, a handle, a blade, a cork, a wheel), never the whole thing.',
    `- "becomes" (optional): what the thing turns into on these reactions: ${BECOMES.join(', ')}. toast = when toasted brown, burn = when burnt (only when it becomes a specific thing: toast becomes "burnt toast"; burning to ash is the default, so never give "ash"), melt = when melted (a snowball becomes "puddle"), freeze = when frozen solid, break = when shattered (only when the word list has its broken form). Values are words from the word list below. Most things have no "becomes" at all.`,
    `- "emits" (optional, at most 4): what the thing gives off by itself: [{"event": one of ${EVENTS.join(', ')}, "at": an anchor selector ("@slot" = every slot, "@emit", "@base", "@inside", "@top"), "when": optional condition ("@slider" = while its slider/lever is down, "@light" = while its light is on, or a state such as "on_fire"), "temp": degrees C for heat and cold, "power": 0-10 (default 1), "radius": optional {"v": number, "u": "h"} in multiples of the thing's height}]. Only for things that are a source: heaters, flames (600 to 1000 C), magnets, fridges. Use only anchor types the thing has.`,
    '- Do not give size, mass or any other field. Light and sound are not events here: a lamp emits nothing unless it gets hot.',
    '',
    'Examples:',
    '"toaster": {"mat": "metal", "parts": {"knob": "plastic"}, "flags": ["conductive", "holdable", "electric"], "emits": [{"event": "heat", "at": "@slot", "when": "@slider", "temp": 250}]}',
    '"magnet": {"mat": "metal", "flags": ["conductive", "holdable", "magnet"], "emits": [{"event": "magnet", "at": "@base", "radius": {"v": 10, "u": "h"}}]}',
    '"slice of bread": {"mat": "food", "flags": ["flammable", "toastable", "edible", "holdable", "floats"], "becomes": {"toast": "toast"}}',
    '',
    'Think about the real thing the word names, at the size given. Be literal and conservative: a flag only when it is plainly true of that thing.',
    '',
    `Word list (for "becomes" values): ${setWords.join(', ')}.`,
  ].join('\n');
}

const line = (it: PropsItem): string =>
  `- "${it.word}": size ${it.size} (${it.box.join(' x ')} m), rig ${it.rig}; parts: ${it.parts.join(', ') || 'none named'}; unit candidates: ${it.units.join(', ') || 'none'}; anchors: ${it.anchors.join(', ')}`;

/** A pass's request for a batch of words. */
export function propsUser(items: readonly PropsItem[]): string {
  return [`Give the props of these ${items.length} things:`, ...items.map(line), '', 'Answer with the JSON object only.'].join('\n');
}

/** The tie-break request: the words two passes disagreed on, with both answers and where they differ. */
export function propsTieBreakUser(items: ReadonlyArray<{ item: PropsItem; a: LlmProps; b: LlmProps; diff: string[] }>): string {
  return [
    `Two earlier answers disagreed on these ${items.length} things. For each, decide the correct props, looking hard at the fields that differ, and answer with the full props for every word (same JSON object format).`,
    ...items.flatMap(({ item, a, b, diff }) => [line(item), `    answer A: ${JSON.stringify(a)}`, `    answer B: ${JSON.stringify(b)}`, `    they differ on: ${diff.join('; ')}`]),
    '',
    'Answer with the JSON object only.',
  ].join('\n');
}

/**
 * Mend what a model gets wrong in passing, so one bad value does not lose a word: flags, part materials,
 * `becomes` keys and emitters outside the schema are dropped (and listed), unknown fields too.
 */
function mend(v: unknown, fixes: string[]): unknown {
  if (!v || typeof v !== 'object') return v;
  const o = { ...(v as Record<string, unknown>) };
  for (const k of Object.keys(o)) if (!['mat', 'parts', 'flags', 'unit', 'becomes', 'emits'].includes(k)) {
    fixes.push(`field ${k}`);
    delete o[k];
  }
  if (Array.isArray(o.flags)) o.flags = o.flags.filter((f) => (FLAGS as readonly unknown[]).includes(f) || (fixes.push(`flag ${String(f)}`), false));
  if (o.parts && typeof o.parts === 'object') o.parts = Object.fromEntries(Object.entries(o.parts as Record<string, unknown>).filter(([k, m]) => (MATERIALS as readonly unknown[]).includes(m) || (fixes.push(`parts.${k} ${String(m)}`), false)));
  if (o.becomes && typeof o.becomes === 'object') o.becomes = Object.fromEntries(Object.entries(o.becomes as Record<string, unknown>).filter(([k, w]) => ((BECOMES as readonly string[]).includes(k) && typeof w === 'string' && w.length > 0) || (fixes.push(`becomes.${k}`), false)));
  if (Array.isArray(o.emits)) o.emits = o.emits.filter((e) => EmitSchema.safeParse(e).success || (fixes.push(`emit ${JSON.stringify(e)}`), false));
  if (o.unit !== undefined && typeof o.unit !== 'string') delete o.unit;
  return o;
}

/** Parse a pass's answer: each word's props, mended and strictly checked, and what was wrong with the rest. */
export function parseProps(text: string, items: readonly PropsItem[]): { ok: Map<string, LlmProps>; bad: Array<{ word: string; why: string }>; fixed: Array<{ word: string; dropped: string[] }> } {
  const ok = new Map<string, LlmProps>();
  const bad: Array<{ word: string; why: string }> = [];
  const fixed: Array<{ word: string; dropped: string[] }> = [];
  let obj: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(text) as unknown;
    obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    // some models wrap the answer once ({"props": {...}})
    const keys = Object.keys(obj);
    if (keys.length === 1 && !items.some((i) => i.word === keys[0]) && obj[keys[0]] && typeof obj[keys[0]] === 'object') obj = obj[keys[0]] as Record<string, unknown>;
  } catch (e) {
    for (const it of items) bad.push({ word: it.word, why: `not JSON: ${(e as Error).message}` });
    return { ok, bad, fixed };
  }
  for (const it of items) {
    const v = obj[it.word];
    if (!v) {
      bad.push({ word: it.word, why: 'missing' });
      continue;
    }
    const fixes: string[] = [];
    const r = LlmPropsSchema.safeParse(mend(v, fixes));
    if (fixes.length) fixed.push({ word: it.word, dropped: fixes });
    if (!r.success) {
      bad.push({ word: it.word, why: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      continue;
    }
    ok.set(it.word, clean(r.data, it.word));
  }
  return { ok, bad, fixed };
}

/** Normalise an answer: flags in schema order, a unit and part materials only for parts the figure has. */
function clean(p: LlmProps, word: string): LlmProps {
  const fig = getFigure(word);
  const names = new Set(fig?.parts.map((q) => q.name) ?? []);
  const out: LlmProps = { mat: p.mat, flags: sortFlags(p.flags) };
  if (p.parts) {
    const parts = Object.fromEntries(Object.entries(p.parts).filter(([k, m]) => names.has(k) && m !== p.mat));
    if (Object.keys(parts).length) out.parts = parts;
  }
  if (p.unit && names.has(p.unit)) out.unit = p.unit;
  if (p.becomes && Object.keys(p.becomes).length) out.becomes = p.becomes;
  if (p.emits?.length) out.emits = p.emits.map(normEmit);
  return out;
}
const normEmit = (e: Emit): Emit => ({ ...e, power: e.power ?? 1 });

/** Where two answers differ, field by field (flags one by one), and the share of items they agree on. */
export function compareProps(a: LlmProps, b: LlmProps): { diff: string[]; agree: number } {
  const diff: string[] = [];
  let items = 0;
  const same = (k: string, x: unknown, y: unknown) => {
    items++;
    if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) diff.push(`${k}: ${JSON.stringify(x ?? null)} vs ${JSON.stringify(y ?? null)}`);
  };
  same('mat', a.mat, b.mat);
  const fa = new Set<Flag>(a.flags);
  const fb = new Set<Flag>(b.flags);
  for (const f of sortFlags([...fa, ...fb])) {
    items++;
    if (fa.has(f) !== fb.has(f)) diff.push(`flag ${f}: ${fa.has(f) ? 'A' : 'B'} only`);
  }
  same('unit', a.unit, b.unit);
  same('parts', sorted(a.parts), sorted(b.parts));
  same('becomes', sorted(a.becomes), sorted(b.becomes));
  same('emits', emitsKey(a.emits), emitsKey(b.emits));
  return { diff, agree: items ? (items - diff.length) / items : 1 };
}
const sorted = (o: Record<string, unknown> | undefined) => (o ? Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1))) : undefined);
/** Emitters compared on event, anchor and condition, temperatures to the nearest 50 °C. */
const emitsKey = (l: Emit[] | undefined) =>
  l?.length ? l.map((e) => `${e.event}${e.at}${e.when ?? ''}${e.temp !== undefined ? Math.round(e.temp / 50) * 50 : ''}${e.radius ? `r${e.radius.v}${e.radius.u}` : ''}`).sort() : undefined;
