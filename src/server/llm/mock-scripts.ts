import type { CompactWorld } from '../../shared/schema';
import type { Program, Step2 } from '../../shared/program/schema';
import type { JobMeta, JudgeItem } from './provider';

/**
 * Canned v2 scripts for MOCK_LLM=1 (§3.10, §6.2): picked by command keywords, with ids filled in from the world
 * context, written the way the system prompt asks the model to write them. Things are reached through their
 * anchors: the toaster's free slot and its slider, a door's hinge (a building's door by name), a chair's seat, a
 * dog's tail by kind. A thing a script needs that is not in the world is spawned first.
 */
export function mockScript(command: string, ctx: CompactWorld): Step2[] {
  // a repair of a failed chain (client/app/repair.ts): "[repair] <actor> could not <verb>: <what they said> ..."
  const rep = /^\[repair\] (\S+) could not/.exec(command);
  if (rep) {
    const who = ctx.entities.find((e) => e.id === rep[1])?.id;
    return who ? [{ op: 'anim', id: who, name: 'shrug' }, { op: 'say', id: who, text: 'Oh well.' }] : [{ op: 'say', text: 'Oh well.' }];
  }
  const c = command.toLowerCase();
  const find = (re: RegExp) => ctx.entities.find((e) => re.test(e.word))?.id;
  const house = find(/house|hut|cabin|castle/);
  const flower = find(/flower|sprout|sapling|plant/);
  const any = ctx.target ?? ctx.entities[0]?.id;
  /** An id from the world, or a ref spawned near the player first. */
  const need = (re: RegExp, word: string, ref: string, first: Step2[]): string => {
    const id = find(re);
    if (id) return id;
    first.push({ op: 'spawn', ref, word, at: { rel: 'front', of: 'player', dist: 'near', height: 'ground' } });
    return ref;
  };
  if (/disappear|clear|delete everything|remove everything/.test(c)) return [{ op: 'remove', id: 'all', how: 'fade' }];
  if (/\b(night|dark|stars come out)\b/.test(c)) return [{ op: 'sky', time: 'night' }, { op: 'say', text: 'Night falls and the lamps flicker on.' }];
  if (/\b(sunset|dusk|evening)\b/.test(c)) return [{ op: 'sky', time: 'sunset' }];
  if (/\b(dawn|sunrise|morning)\b/.test(c)) return [{ op: 'sky', time: 'dawn' }];
  if (/\b(daytime|noon|make it day)\b/.test(c)) return [{ op: 'sky', time: 'day' }];

  // the people a command names, in the order it names them (the knight ... the man), else the world's people
  const PEOPLE = /\b(knight|man|woman|girl|boy|farmer|blacksmith|baby)\b/g;
  const named = [...c.matchAll(PEOPLE)].map((m) => find(new RegExp(`^${m[1]}$`))).filter((x): x is string => !!x);
  const people = [...new Set([...named, ...ctx.entities.filter((e) => e.kind === 'human').map((e) => e.id)])];
  const tool = find(/^(sword|axe|stick|knife|dagger|club|hammer|spear|machete)$/);
  // a prank (a butt smacked, a wedgie...): a call to its verb, which plays the whole joke. "I ..." is the player
  const PRANKS: Array<[RegExp, string]> = [
    [/\b(?:spank|spanks)\b.*\bbaby\b/, 'spank'],
    [/\b(?:tickle|tickles)\b.*\bbaby\b/, 'tickle'],
    [/\b(?:smack|smacks|slap|slaps|spank|spanks)\b.*\b(?:ass|butt|bum|behind|bottom|rear)\b/, 'smack_butt'],
    [/\bwedgie\b/, 'wedgie'],
    [/\bwet willy\b/, 'wet_willy'],
    [/\bnoogie\b/, 'noogie'],
    [/\b(?:fart|farts)\b/, 'fart_at'],
    [/\b(?:moon|moons)\b/, 'moon'],
    [/\b(?:flip|flips)\b.*\boff\b/, 'flip_off'],
  ];
  const prank = PRANKS.find(([re]) => re.test(c))?.[1];
  if (prank) {
    const self = /^(?:i|we)\b/.test(c) || !named.length ? 'player' : named[0];
    const target = named.find((p) => p !== self) ?? (ctx.target && ctx.target !== self ? ctx.target : undefined) ?? people.find((p) => p !== self);
    if (target) return [{ op: 'call', verb: prank, roles: { self, target } }];
  }
  // a head (or an arm, a hat, a tail) knocked or cut off: the one with the weapon swings it, the part comes off as
  // a thing of its own and a body without its head falls over by itself (cartoon: a paper cutout's head pops off)
  const off = /\b(?:cut|cuts|chop|chops|knock|knocks|slice|slices|lop|lops)\b.*\b(head|arm|hat|tail)\b.*\boff\b|\b(?:cut|cuts|chop|chops|knock|knocks|lop|lops) off\b.*\b(head|arm|hat|tail)\b|\b(behead|beheads|decapitate|decapitates)\b/.exec(c);
  if (off && people.length >= 2) {
    const [who, victim] = people;
    const part = off[1] ?? off[2] ?? 'head';
    const kind = part === 'arm' ? 'upper_arm:r' : part;
    return [
      { op: 'call', verb: 'strike', roles: tool ? { self: who, target: victim, tool } : { self: who, target: victim } },
      { op: 'detach', id: victim, part: `${victim}%${kind}`, ref: part },
      // a head off is death: the world has the one who did it and those near react (engine/death.ts)
      ...(part === 'head' ? [] : [{ op: 'say' as const, id: victim, text: 'Oops!', dur: 1.2 }]),
    ];
  }
  // a held thing swung round over the head (a snake, a lasso, a flag)
  const whirled = /\b(?:swing|swings|whirl|whirls|twirl|twirls|spin|spins)\b (?:the |a |his |her |its )?([a-z]+)\b.*\b(?:around|round|over|above)\b.*\bhead\b/.exec(c);
  if (whirled && people.length) {
    // "picks up the snake and swings it": it is what was picked up
    const word = whirled[1] === 'it' ? /\b(?:picks? up|grabs?|takes?) (?:the |a )?([a-z]+)/.exec(c)?.[1] : whirled[1];
    const item = word ? find(new RegExp(`^${word}$`)) : undefined;
    if (item) return [{ op: 'call', verb: 'whirl', roles: { self: people[0], item } }, { op: 'set', id: people[0], expression: 'laughing' }];
  }
  // a blow with a held thing: "the woman hits the man with the stick", "chop the tree with the axe"
  const blow = /\b(?:hit|hits|strike|strikes|whack|whacks|smack|smacks|chop|chops|stab|stabs|slash|slashes|bonk|bonks)\b(?: down)? (?:the |a )?([a-z]+)/.exec(c);
  if (blow && people.length) {
    const target = find(new RegExp(`^${blow[1]}$`));
    const by = /\bwith (?:the |a |his |her )?([a-z]+)/.exec(c)?.[1];
    const held = by ? find(new RegExp(`^${by}$`)) : tool;
    const who = people.find((p) => p !== target);
    if (target && who) {
      const out: Step2[] = [{ op: 'call', verb: 'strike', roles: held ? { self: who, target, tool: held } : { self: who, target } }];
      if (/\bchop\b|\bchops\b/.test(c) && /tree/.test(target)) out.push({ op: 'anim', id: target, name: 'fall_over' });
      else out.push({ op: 'say', id: target, text: 'Ow!', dur: 1 });
      return out;
    }
  }

  // the toaster: a slice into a free slot, then its lever (the slider) down and up again
  if (/toaster/.test(c) && /\b(bread|slice|load|put)\b/.test(c)) {
    const out: Step2[] = [];
    const toaster = need(/^toaster$/, 'toaster', 'toaster', out);
    const slice = need(/^slice of bread$/, 'slice of bread', 'slice', out);
    out.push({
      op: 'if',
      cond: { free: `${toaster}@slot` },
      then: [
        { op: 'move', id: slice, to: { anchor: `${toaster}@top` }, style: 'hop' },
        { op: 'attach', id: slice, to: toaster, where: `${toaster}@slot` },
        { op: 'say', id: toaster, text: 'Ready to toast.', dur: 1.5 },
      ],
      else: [{ op: 'say', id: toaster, text: 'Full!', dur: 1.5 }],
    });
    return out;
  }
  if (/toast|lever/.test(c) && find(/^toaster$/)) {
    const toaster = find(/^toaster$/)!;
    return [
      { op: 'operate', id: toaster, part: `${toaster}@slider`, to: 1 },
      { op: 'say', id: toaster, text: 'Tick tick tick...', dur: 2.5 },
      { op: 'wait', dur: 3 },
      { op: 'set', id: `${toaster}@slot`, word: 'toast' },
      { op: 'operate', id: toaster, part: `${toaster}@slider`, to: 0 },
      { op: 'par', do: [{ op: 'anim', id: `${toaster}@slot`, name: 'hop' }, { op: 'say', id: toaster, text: 'Ding!', dur: 1.5 }] },
    ];
  }

  // a door: a code-drawn one by its hinge, a building's by the joint's name
  if (/\b(open|close|shut)\b/.test(c) && /door|gate|fridge|refrigerator/.test(c)) {
    const to = /\bopen\b/.test(c) ? 1 : 0;
    const word = /fridge|refrigerator/.test(c) ? /^refrigerator$/ : /gate/.test(c) ? /gate$/ : /^door$/;
    const out: Step2[] = [];
    const thing = find(word);
    if (thing) return [{ op: 'operate', id: thing, part: `${thing}@hinge`, to, dur: 0.6 }, { op: 'say', id: thing, text: to ? 'Creak...' : 'Click.', dur: 1.2 }];
    if (house) return [{ op: 'operate', id: house, part: `${house}.door`, to: to ? 'open' : 'closed' }];
    const door = need(/^door$/, 'door', 'door', out);
    return [...out, { op: 'operate', id: door, part: `${door}@hinge`, to, dur: 0.6 }];
  }

  // someone sits: the use claims a free seat, the attach seats them on it
  if (/\b(sit|sits|seat)\b/.test(c)) {
    const out: Step2[] = [];
    // the one the command names, else the nearest person; the seat it names, else the nearest
    const person = /\b(woman|man|girl|boy)\b/.exec(c)?.[1];
    const seat = /\b(chair|stool|bench|sofa)\b/.exec(c)?.[1];
    const who = need(person ? new RegExp(`^${person}$`) : /^(woman|man|girl|boy)$/, person ?? 'woman', person ?? 'woman', out);
    const chair = need(seat ? new RegExp(`^${seat}$`) : /^(chair|stool|bench|sofa)$/, seat ?? 'chair', seat ?? 'chair', out);
    out.push({
      op: 'use',
      id: who,
      at: `${chair}@seat`,
      as: 's',
      do: [{ op: 'attach', id: who, to: chair, where: 's' }],
      else: [{ op: 'say', id: who, text: 'No room.', dur: 1.5 }],
    });
    return out;
  }

  // a dog wags its tail: the tail is reached by kind, swung there and back four times
  if (/\bwag/.test(c)) {
    const out: Step2[] = [];
    const dog = need(/^(dog|puppy)$/, 'dog', 'dog', out);
    out.push({ op: 'pose', id: dog, part: `${dog}%tail`, rot: [0, 35, 0], times: 4, dur: 0.25 }, { op: 'say', id: dog, text: 'woof!', dur: 1 });
    return out;
  }

  if (/water/.test(c) && flower)
    return [
      { op: 'spawn', ref: 'can', word: 'watering can', at: { rel: 'above', of: flower, height: 'low' } },
      { op: 'set', id: 'can', tilt: -45, dur: 0.5 },
      { op: 'par', do: [{ op: 'effect', name: 'water_spray', id: 'can', dur: 2.5 }, { op: 'set', id: flower, scale: 2.2, dur: 2.5, delay: 0.5 }] },
      { op: 'set', id: flower, word: 'sunflower' },
      { op: 'par', do: [{ op: 'set', id: 'can', tilt: 0, dur: 0.4 }, { op: 'effect', name: 'sparkle', id: flower, dur: 1.5 }] },
      { op: 'remove', id: 'can', how: 'fade' },
    ];
  // a fire put out: a person (the one named, else the nearest) fetches the bucket and throws its water over the
  // burning thing; extinguish walks them to the bucket and to the fire's edge (§1d)
  if (/\b(out|extinguish|douse)\b/.test(c) && /fire|burn|flame|extinguish|douse/.test(c)) {
    const out: Step2[] = [];
    const burning = ctx.entities.find((e) => e.state?.on_fire === true)?.id ?? house ?? any;
    if (burning) {
      const person = /\b(woman|man|girl|boy|farmer|blacksmith)\b/.exec(c)?.[1];
      const who = person ? need(new RegExp(`^${person}$`), person, person, out) : (ctx.entities.find((e) => e.kind === 'human')?.id ?? need(/^man$/, 'man', 'man', out));
      const bucket = need(/^bucket$/, 'bucket', 'bucket', out);
      out.push({ op: 'call', verb: 'extinguish', roles: { self: who, target: burning, tool: bucket } });
      return out;
    }
  }
  if (/fire|burn/.test(c) && house)
    return [
      { op: 'set', id: house, state: { on_fire: true } },
      { op: 'anim', id: house, name: 'shake' },
      { op: 'say', text: 'The house is on fire!' },
    ];
  if (/cat/.test(c) && house)
    return [
      { op: 'spawn', ref: 'cat', word: 'cat', at: { rel: 'near', of: house, height: 'ground' } },
      { op: 'move', id: 'cat', to: { rel: 'on', of: house, height: 'ground' }, style: 'hop' },
      { op: 'say', id: 'cat', text: 'meow' },
      { op: 'wait', dur: 1 },
      { op: 'drop', id: 'cat' },
      { op: 'anim', id: 'cat', name: 'wobble' },
    ];
  if (/dog|walks up|comes to me/.test(c))
    return [
      { op: 'spawn', ref: 'dog', word: 'dog', at: { rel: 'offscreen', of: 'player', height: 'ground' } },
      { op: 'move', id: 'dog', to: { rel: 'near', of: 'player', dist: 'close', height: 'ground' }, style: 'walk' },
      { op: 'anim', id: 'dog', name: 'hop', times: 2 },
      { op: 'say', id: 'dog', text: 'woof!' },
    ];
  if (/knight|bow/.test(c))
    return [
      { op: 'spawn', ref: 'knight', word: 'knight', at: { rel: 'front', of: 'player', height: 'ground' }, face: 'player' },
      { op: 'set', id: 'knight', tilt: 25, dur: 0.6 },
      { op: 'wait', dur: 0.5 },
      { op: 'set', id: 'knight', tilt: 0, dur: 0.6 },
      { op: 'say', id: 'knight', text: 'My liege.' },
    ];
  if (/grow|bigger|huge/.test(c) && any) return [{ op: 'set', id: any, scale: 2.5, dur: 1.5 }, { op: 'effect', name: 'sparkle', id: any, dur: 1 }];
  if (/wizard tower|crooked/.test(c))
    return [
      {
        op: 'build',
        ref: 'tower',
        word: 'wizard tower',
        at: { rel: 'front', of: 'player', dist: 'far', height: 'ground' },
        parts: [
          { name: 'base', shape: 'cylinder', r: 2.2, h: 9, mat: 'stone', color: 'grey' },
          { name: 'ring', shape: 'cylinder', on: 'base', r: 2.6, h: 0.4, mat: 'stone', color: 'dark grey' },
          { name: 'hat', shape: 'cone', on: 'ring', r: 2.8, h: 5, mat: 'shingle', color: 'purple', lean: [1.2, 0.4] },
          { shape: 'stairs', on: 'base', at: 'front', w: 1.4, h: 0.6, d: 1.2, mat: 'stone', color: 'grey' },
        ],
      },
      { op: 'effect', name: 'sparkle', id: 'tower', dur: 2 },
    ];
  if (/cottage|blue house|red door/.test(c))
    return [
      { op: 'build', ref: 'cottage', word: 'cottage', at: { rel: 'front', of: 'player', dist: 'far', height: 'ground' }, params: { color: 'blue', doorColor: 'red' } },
      { op: 'effect', name: 'sparkle', id: 'cottage', dur: 1.5 },
    ];
  if (/shrink|smaller|tiny/.test(c) && any) return [{ op: 'set', id: any, scale: 0.4, dur: 1 }];
  // someone does a thing the verb library lacks ("the man does a rain dance"): a call the ladder resolves (§4.1),
  // writing the program the first time
  const does = /^(?:the |a |an )?([a-z]+) (?:does|do|performs|starts) (?:a |an |the )?([a-z][a-z ]{1,30}?)\s*[.!]?$/.exec(c);
  if (does) {
    const out: Step2[] = [];
    const who = need(new RegExp(`^${does[1]}$`), does[1], does[1], out);
    const verb = does[2].trim().replace(/[\s-]+/g, '_');
    out.push({ op: 'call', verb, roles: { self: who } });
    return out;
  }
  // default: spawn the last noun-ish token in front of the player
  const words = c.replace(/[^a-z\s]/g, '').split(/\s+/).filter((w) => w.length > 2 && !['the', 'and', 'spawn', 'make', 'create', 'appear', 'appears', 'please', 'with', 'into', 'here', 'there'].includes(w));
  const word = words[words.length - 1] ?? 'rock';
  return [
    { op: 'spawn', ref: word, word, at: { rel: 'front', of: 'player', height: 'ground' } },
    { op: 'anim', id: word, name: 'bounce' },
  ];
}

/* ----- mock model jobs (design §4.6): the model a canned LLM writes for an unknown word ----- */

/**
 * The model JSON the mock writes for a word (MOCK_LLM=1), or null for words it has none for (the job then fails
 * and the word keeps its placeholder card). A segway is a prop: a deck to stand on between two wheels that spin,
 * and a handlebar column. A jackalope is a creature: the quadruped kit as a hare, with antlers as extras.
 */
export function mockModel(word: string, regen?: string): Record<string, unknown> | null {
  const w = word.toLowerCase().trim().replace(/^(a|an|the)\s+/, '');
  const m = w === 'segway' ? SEGWAY : w === 'jackalope' ? JACKALOPE : null;
  // a regeneration (1f) must not repeat the retired model: the mock's second take is a shade darker
  return m && regen ? { ...m, parts: m.parts.map((p, i) => (i === 0 ? { ...p, color: `#${regen.slice(0, 6).replace(/[^0-9a-f]/g, '0')}` } : p)) } : m;
}

const SEGWAY = {
  v: 1,
  word: 'segway',
  h: 1.2,
  rig: 'prop',
  parts: [
    { name: 'deck', shape: 'box', size: [0.38, 0.05, 0.22], at: [0, 0.18, 0], color: 'darkgray', kind: 'stand' },
    { name: 'mat', shape: 'box', size: [0.32, 0.012, 0.17], at: [0, 0.211, 0], parent: 'deck', color: 'black' },
    { name: 'wheelL', shape: 'cyl', size: [0.4, 0.08, 0.4], at: [0.24, 0.2, 0], rot: [0, 0, 90], parent: 'deck', color: 'rubber', kind: 'wheel', mover: { kind: 'spin', axis: 'x', amount: 360 } },
    { name: 'hubL', shape: 'cyl', size: [0.16, 0.02, 0.16], at: [0.29, 0.2, 0], rot: [0, 0, 90], parent: 'wheelL', color: 'silver' },
    { name: 'wheelR', shape: 'cyl', size: [0.4, 0.08, 0.4], at: [-0.24, 0.2, 0], rot: [0, 0, 90], parent: 'deck', color: 'rubber', kind: 'wheel', mover: { kind: 'spin', axis: 'x', amount: 360 } },
    { name: 'hubR', shape: 'cyl', size: [0.16, 0.02, 0.16], at: [-0.29, 0.2, 0], rot: [0, 0, 90], parent: 'wheelR', color: 'silver' },
    { name: 'column', shape: 'cyl', size: [0.05, 0.75, 0.05], at: [0, 0.58, 0.04], parent: 'deck', color: 'silver', kind: 'post' },
    { name: 'bar', shape: 'capsule', size: [0.04, 0.45, 0.04], at: [0, 0.965, 0.04], rot: [0, 0, 90], parent: 'column', color: 'black', kind: 'handle' },
    { name: 'light', shape: 'ball', size: [0.05, 0.05, 0.03], at: [0, 0.88, 0.07], parent: 'column', color: 'white', kind: 'lamp', mover: { kind: 'light' } },
  ],
  props: { mat: 'metal', parts: { wheelL: 'rubber', wheelR: 'rubber', mat: 'rubber', bar: 'rubber' }, flags: ['conductive', 'rideable', 'electric'] },
};

const ANTLER = '#e3d3b0';
const JACKALOPE = {
  v: 1,
  word: 'jackalope',
  h: 0.5,
  rig: 'quad',
  kit: {
    color: '#a87b52', belly: '#ecdcc2', bodyLen: 0.64, bodyH: 0.34, bodyW: 0.32, bodyShape: 'ball', legL: 0.14, legW: 0.09,
    neckL: 0.06, neckLean: 40, headLen: 0.26, headH: 0.22, headW: 0.2, snoutLen: 0.08, snoutH: 0.1, snoutW: 0.12, nose: '#d98a8a',
    ears: 'long', earSize: 0.22, tail: 'fluffy', tailColor: '#f4efe6',
  },
  parts: [
    { name: 'antlerL', shape: 'capsule', size: [0.04, 0.42, 0.04], at: [0.09, 0.7, 0.3], rot: [0, 0, -15], parent: 'head', color: ANTLER, kind: 'horn' },
    { name: 'tineL', shape: 'capsule', size: [0.03, 0.18, 0.03], at: [0.16, 0.76, 0.3], rot: [0, 0, -55], parent: 'antlerL', color: ANTLER, kind: 'horn' },
    { name: 'browTineL', shape: 'capsule', size: [0.03, 0.16, 0.03], at: [0.1, 0.83, 0.35], rot: [40, 0, 0], parent: 'antlerL', color: ANTLER, kind: 'horn' },
    { name: 'antlerR', shape: 'capsule', size: [0.04, 0.42, 0.04], at: [-0.09, 0.7, 0.3], rot: [0, 0, 15], parent: 'head', color: ANTLER, kind: 'horn' },
    { name: 'tineR', shape: 'capsule', size: [0.03, 0.18, 0.03], at: [-0.16, 0.76, 0.3], rot: [0, 0, 55], parent: 'antlerR', color: ANTLER, kind: 'horn' },
    { name: 'browTineR', shape: 'capsule', size: [0.03, 0.16, 0.03], at: [-0.1, 0.83, 0.35], rot: [40, 0, 0], parent: 'antlerR', color: ANTLER, kind: 'horn' },
  ],
  props: { mat: 'flesh', flags: ['alive', 'soft'] },
};

/* ----- program jobs (§4.1 rung 4, §6.3) ----- */

/** The rain dance the mock's program job writes: the dancer dances, raises both arms twice to the sky, and rain
 *  falls over them while they call for it. */
export const MOCK_RAIN_DANCE: Program = {
  v: 2,
  class: 'shared',
  verb: 'rain_dance',
  roles: { self: { rig: ['biped'] } },
  note: 'Dance, raise both arms to the sky, and rain falls over the dancer.',
  steps: [
    { op: 'call', verb: 'dance', roles: { self: 'self' } },
    { op: 'anim', id: 'self', name: 'arms_up', times: 2 },
    {
      op: 'par',
      do: [
        { op: 'effect', name: 'rain', id: 'self', dur: 4 },
        { op: 'say', id: 'self', text: 'Rain, rain, come today!', dur: 2 },
        { op: 'anim', id: 'self', name: 'look_around', delay: 1 },
      ],
    },
  ],
};

/**
 * What the mock's job answers (MOCK_LLM=1): for a program job, the rain dance; a moonwalk that names a part and an
 * anchor a person is not guaranteed the first time and is repaired on the second (the repair turn, §4.4); a
 * "glorp" that never validates; and for any other verb a little program of hops and a line, so the ladder runs
 * end to end on every phrase.
 */
export function mockJob(meta: Extract<JobMeta, { job: 'program' }>, messages: ReadonlyArray<{ role: string; content: string }>): unknown {
  const answer = mockProgram(meta, messages) as { program?: Program };
  // a regeneration (1f) must not repeat the retired program: the mock's next take carries a note naming it
  if (meta.regen && answer?.program) return { program: { ...answer.program, note: `A second take on ${meta.regen}.` } };
  return answer;
}

function mockProgram(meta: Extract<JobMeta, { job: 'program' }>, _messages: ReadonlyArray<{ role: string; content: string }>): unknown {
  const { verb, phrase, attempt } = meta;
  if (verb === 'rain_dance') return { program: MOCK_RAIN_DANCE };
  if (verb === 'moonwalk') {
    if (attempt === 1)
      return {
        program: {
          v: 2,
          class: 'shared',
          verb,
          roles: { self: { rig: ['biped'] } },
          steps: [
            { op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 40], dur: 0.3 },
            { op: 'move', id: 'self', to: { anchor: 'self@seat' }, style: 'slide' },
          ],
        },
      };
    return {
      program: {
        v: 2,
        class: 'shared',
        verb,
        roles: { self: { rig: ['biped'] } },
        steps: [
          { op: 'move', id: 'self', by: [0, 0, { v: -1.5, u: 'leg', of: 'self' }], style: 'slide', dur: 2 },
          { op: 'anim', id: 'self', name: 'spin' },
        ],
      },
    };
  }
  if (verb === 'glorp') return { program: { v: 2, class: 'shared', verb, roles: { self: {} }, steps: [{ op: 'sky', time: 'night' }] } };
  return {
    program: {
      v: 2,
      class: 'shared',
      verb,
      roles: { self: {} },
      steps: [
        { op: 'anim', id: 'self', name: 'hop', times: 2 },
        { op: 'say', id: 'self', text: `*${phrase}*`.slice(0, 120), dur: 1.5 },
      ],
    },
  };
}

/* ----- the pairing judge (§8.4 1f, gen/pairing.ts) ----- */

/** Small creatures the mock judge thinks absurd doing a person's thing to something (a ladybug opening a fridge). */
const TINY = new Set(['ladybug', 'butterfly', 'spider', 'goldfish']);
const PERSON_VERBS = new Set(['sit', 'open', 'close', 'pick_up', 'insert', 'toast', 'push', 'pull', 'throw', 'carry', 'ride', 'mount', 'operate', 'press', 'toggle', 'switch', 'turn', 'give', 'drink']);

/**
 * What the mock judge answers (MOCK_LLM=1): every pairing is sensible unless nothing happened when it played, or
 * a tiny creature does a person's verb (a goldfish sitting on the sofa). Enough for tests to see both verdicts; the
 * real judge reads the prompt (llm/judge-prompt.ts).
 */
export function mockJudge(items: readonly JudgeItem[]): unknown {
  return {
    verdicts: items.map((it) => {
      if (!it.trace.length) return { id: it.id, sensible: false, why: 'nothing visibly happened' };
      if (TINY.has(it.actor) && PERSON_VERBS.has(it.verb)) return { id: it.id, sensible: false, why: `a ${it.actor} cannot ${it.verb.replace(/_/g, ' ')} a ${it.target}` };
      return { id: it.id, sensible: true, why: 'plausible' };
    }),
  };
}

/** The sound an animal makes, for the mock's answers. */
function animalSound(word: string): string {
  if (/dog|puppy|hound/.test(word)) return 'Woof!';
  if (/cat|kitten|tabby/.test(word)) return 'Meow!';
  if (/duck|goose/.test(word)) return 'Quack!';
  if (/horse|pony/.test(word)) return 'Neigh!';
  if (/chicken|hen|rooster/.test(word)) return 'Cluck!';
  if (/snake/.test(word)) return 'Hiss!';
  return 'Squeak!';
}

/**
 * A talk job's canned answer (routes/talk.ts): three lines for `suggest` (a dog's are the owner's examples), and for
 * `say` a reply in character with what the line asks for: fetch a ball or stick that is near, dance, wave, come
 * over, sit on a seat that is near.
 */
export function mockTalk(meta: Extract<JobMeta, { job: 'talk' }>): unknown {
  const word = meta.word.toLowerCase();
  const animal = meta.kind === 'animal';
  if (meta.mode === 'suggest') {
    if (meta.turn > 0) return { lines: ['Tell me more!', animal ? 'Can you do a trick?' : 'Can you wave at me?', 'Is that really true?'] };
    if (/dog|puppy/.test(word)) return { lines: ["Who's a good boy?", 'Want to play fetch?', 'Sit!'] };
    return { lines: [`Nice to see you, ${word}!`, 'Can you dance for me?', animal ? `What do you eat, ${word}?` : 'What do you do all day?'] };
  }
  const line = (meta.line ?? '').toLowerCase();
  const self = meta.target;
  const sound = animal ? animalSound(word) : '';
  // what it remembers of the player (the world line's mood): it brings it up
  const mood = meta.mood ?? '';
  if (!animal && /(angry at|scared of|annoyed with) player/.test(mood)) {
    const why = /\(([^)]*)\)/.exec(mood.slice(mood.indexOf(' player')))?.[1]?.replace(/ \u00d7\d+$/, '') ?? '';
    const what = /smacked .* (ass|butt|behind)/.test(why) ? 'smacking my butt' : why ? 'what you did' : 'that';
    return { reply: `You've got some nerve talking to me after ${what}.`, steps: [{ op: 'set', id: self, expression: 'angry' }, { op: 'anim', id: self, name: 'shake_head' }] };
  }
  if (!animal && /fond of player/.test(mood) && !/fetch|dance|come|follow|sit/.test(line)) return { reply: 'Always good to see you, pal!', steps: [{ op: 'set', id: self, expression: 'happy' }, { op: 'anim', id: self, name: 'wave' }] };
  const find = (re: RegExp) => meta.near.find((x) => re.test(x.word));
  if (/fetch|ball|stick/.test(line)) {
    const item = find(/ball|stick|frisbee|bone|toy/);
    if (!item) return { reply: animal ? `${sound} ...?` : "I don't see anything to fetch.", steps: [{ op: 'anim', id: self, name: 'look_around' }] };
    return { reply: animal ? `${sound} ${sound}` : 'Sure, one moment!', steps: [{ op: 'call', verb: 'fetch', roles: { self, item: item.id, target: 'player' } }] };
  }
  if (/dance/.test(line)) return { reply: animal ? `${sound} Watch this!` : 'Watch my moves!', steps: [{ op: 'call', verb: 'dance', roles: { self } }] };
  if (/come|follow|here/.test(line)) return { reply: animal ? sound : 'Coming!', steps: [{ op: 'move', id: self, to: { rel: 'near', of: 'player', dist: 'close' }, style: animal ? 'hop' : 'walk' }] };
  if (/sit/.test(line)) {
    const seat = find(/chair|bench|stool|sofa|couch|seat/);
    if (seat && !animal) return { reply: "Don't mind if I do.", steps: [{ op: 'call', verb: 'sit', roles: { self, target: seat.id } }] };
    return { reply: animal ? sound : 'Right here?', steps: [{ op: 'anim', id: self, name: 'bow' }] };
  }
  if (/wave|hello|hi\b|hey/.test(line)) return { reply: animal ? sound : 'Hello to you too!', steps: [{ op: 'anim', id: self, name: animal ? 'wag' : 'wave' }] };
  return { reply: animal ? `${sound} ${sound}` : "Ha! You're funny.", steps: [{ op: 'set', id: self, expression: 'happy' }] };
}
