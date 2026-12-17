/**
 * Mischief: one mean-but-funny thing the player can do with an item to someone they look at ("Show woman
 * something shocking" with a laptop, "Beg man for change" with a piggy bank). The player does it from where they
 * stand: their part is a gesture and a line, the item does its bit (a screen glows, a toaster fires a slice), and
 * the victim reacts.
 *
 * Built to scale to thousands of items without writing item-by-victim pairs:
 *
 *  - an item's mischief is a small plain-data entry (`MischiefDef`, JSON-able, checked by `MischiefDefSchema`),
 *    keyed by item words: what the player does, what the item does, and a **reaction tag** with an intensity
 *    (disgust 3, fear 2, gross_wet 2...) it sets off in the victim, plus needs (held or looked at; who it is for);
 *  - reactions belong to the victim's class, written once per tag and level: people (`PERSON_REACT`: a face, a
 *    gesture, a reaction verb from verbs-react.ts, a line from a small pool picked deterministically, a knock-out or
 *    running off at level 3), creatures (`CREATURE_REACT`: a noise and a jump back) and things (a wobble, a fall);
 *  - `mischiefFor` builds the steps from the entry and the tables. A model can later fill entries for new words in
 *    the same format, and the schema checks them, with no code per item.
 *
 * `MISCHIEF` is the hand-written seed set for the Phase 1 demo things. Nothing is ever actually shown: a shocking
 * screen is a censor glow, and the joke is the reactions.
 */
import { z } from 'zod';
import type { Entity } from '../types';
import type { Engine } from '../engine/index';
import type { Step2 } from './schema';
import { ANIM, EFFECTS } from '../schema';
import { EXPRESSIONS, GESTURES, type Expression, type Gesture } from '../gestures';
import { PLAYER_BODY } from '../engine/body';
import { figureOfEntity } from '../engine/transform';
import { partKinds } from '../figure/kinds';
import { anchorSetOf } from './rel';

/* ----- the data format ----- */

/** What a mischief sets off in its victim. */
export const REACTION_TAGS = ['disgust', 'fear', 'pain', 'annoyed', 'embarrassed', 'gross_wet', 'robbed', 'startled', 'sad', 'bored'] as const;
export type ReactionTag = (typeof REACTION_TAGS)[number];
/** Who a mischief is done to: a person, an animal, either, a thing, or anyone or anything. */
export const VICTIMS = ['person', 'creature', 'living', 'thing', 'any'] as const;
export type VictimClass = (typeof VICTIMS)[number];
/** Extra beats after the reaction: a coin goes into the item (begging), the victim trips. */
export const OUTCOMES = ['coin', 'trip'] as const;

type Anim = (typeof ANIM)[number];
type Effect = (typeof EFFECTS)[number];
type Level = 1 | 2 | 3;

const Text = z.string().trim().min(1).max(90);
const LevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const Word = z.string().trim().min(1).max(60);
const ReactSchema = z.object({ tag: z.enum(REACTION_TAGS), level: LevelSchema }).strict();

/**
 * One item's mischief. Texts may say `{target}` (the victim's name) and `{item}` (the item's).
 */
export const MischiefDefSchema = z
  .object({
    /** A unique key ("laptop_shock"). */
    id: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    /** The item words it is for. */
    words: z.array(Word).min(1).max(8),
    /** The button ("Show {target} something shocking"). */
    label: Text,
    /** Whether the item must be held, looked at (lying near: a car, a dog), or either. */
    from: z.enum(['held', 'near', 'either']),
    victim: z.enum(VICTIMS),
    /** The player's part, where they stand: a gesture and a line. */
    player: z.object({ gesture: z.enum(GESTURES as [Gesture, ...Gesture[]]).optional(), say: Text.optional() }).strict().optional(),
    /** The item's part: a whole-thing move, an effect on it, its light on or off, its lid open, a line. */
    item: z
      .object({
        anim: z.enum(ANIM).optional(),
        effect: z.enum(EFFECTS).optional(),
        light: z.enum(['on', 'off']).optional(),
        open: z.literal(true).optional(),
        say: Text.optional(),
      })
      .strict()
      .optional(),
    /** A thing of this word is spawned at the item and lobbed at the victim's head, and pops there. */
    launch: Word.optional(),
    /** An effect on the victim when it lands (a splash, smoke). */
    hit: z.enum(EFFECTS).optional(),
    /** The reaction it sets off, and the victim's line when the pool's won't do the joke. */
    react: ReactSchema.extend({ line: Text.optional() }).strict(),
    outcome: z.enum(OUTCOMES).optional(),
    /** How people near the victim take it (they saw the screen too). */
    bystanders: ReactSchema.optional(),
  })
  .strict();
export type MischiefDef = z.infer<typeof MischiefDefSchema>;

/** Every problem with a set of entries: schema errors by entry, and ids or words given twice. */
export function checkMischief(defs: readonly unknown[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  defs.forEach((d, i) => {
    const r = MischiefDefSchema.safeParse(d);
    if (!r.success) {
      out.push(`#${i}: ${r.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`);
      return;
    }
    if (ids.has(r.data.id)) out.push(`#${i}: id ${r.data.id} given twice`);
    ids.add(r.data.id);
  });
  return out;
}

/* ----- reactions, by the victim's class ----- */

/** A reaction verb (verbs-react.ts). */
type ReactVerb = 'gag' | 'cower' | 'hands_up';
interface PersonBeat {
  face: Expression;
  anim?: Anim;
  verb?: ReactVerb;
  /** An effect on them (drips off someone soaked). */
  fx?: Effect;
  /** Off and away from the player (`avoid`). */
  flee?: true;
  /** Knocked out (the wake-up button brings them round). */
  ko?: true;
}
interface PersonReaction {
  /** Lines by level (1, 2, 3): one is picked by the victim, item and tag, never at random. */
  lines: [string[], string[], string[]];
  beats: [PersonBeat, PersonBeat, PersonBeat];
}

export const PERSON_REACT: Record<ReactionTag, PersonReaction> = {
  disgust: {
    lines: [
      ['Ew.', 'Gross!', 'Ugh, why?', "That's nasty."],
      ['Bleurgh!', "I think I'm gonna be sick...", "That's DISGUSTING!", 'Get that away from me!'],
      ['WHY would you show me that?!', 'I can never unsee that!', 'My eyes! MY EYES!', 'I need to bleach my brain.'],
    ],
    beats: [{ face: 'confused', anim: 'shake_head' }, { face: 'sad', verb: 'gag' }, { face: 'sad', anim: 'cover_eyes', verb: 'gag', flee: true }],
  },
  fear: {
    lines: [
      ['Eep!', 'Uh... hi?', 'Stay back!'],
      ["Please don't hurt me!", 'Take whatever you want!', 'Okay okay okay!'],
      ['AAAAAAAH!', 'RUN! EVERYBODY RUN!', 'Nope. Nope nope nope.'],
    ],
    beats: [{ face: 'scared', anim: 'gasp' }, { face: 'scared', verb: 'hands_up' }, { face: 'scared', verb: 'cower', flee: true }],
  },
  pain: {
    lines: [
      ['Ow!', 'Hey! That hurt!', 'Ouch!'],
      ['OWWW!', 'What is WRONG with you?!', "That's gonna bruise!"],
      ['Urk...', '*thud*', 'Mummy...?'],
    ],
    beats: [{ face: 'angry', anim: 'jump' }, { face: 'angry', anim: 'stomp' }, { face: 'surprised', ko: true }],
  },
  annoyed: {
    lines: [
      ['Rude.', 'Really?', 'Seriously?'],
      ['Cut it out!', 'Do you MIND?!', 'Unbelievable.'],
      ["That's it, I'm leaving.", "I'm telling everyone about you!", 'Never talk to me again!'],
    ],
    beats: [{ face: 'angry', anim: 'shake_head' }, { face: 'angry', anim: 'hands_on_hips' }, { face: 'angry', anim: 'stomp', flee: true }],
  },
  embarrassed: {
    lines: [
      ['Heh... heh.', 'Um.', 'Please stop.'],
      ["Everyone's looking!", 'Why would you DO that?', 'I want to disappear.'],
      ["I'm moving to another town!", 'My life is over!', "I'll never live this down!"],
    ],
    beats: [{ face: 'confused', anim: 'shrug' }, { face: 'sad', anim: 'facepalm' }, { face: 'sad', anim: 'cover_eyes', flee: true }],
  },
  gross_wet: {
    lines: [
      ["Hey! I'm wet!", 'Eww, drips.', 'Was that... wet?'],
      ["I'm SOAKED!", "It's in my shoes!", 'Why is it STICKY?!'],
      ['This was my only outfit!', "I'm going home to shower. Forever.", "I'll never be dry again!"],
    ],
    beats: [{ face: 'surprised', anim: 'shake' }, { face: 'sad', anim: 'shake', fx: 'drip' }, { face: 'sad', anim: 'cry', fx: 'drip', flee: true }],
  },
  robbed: {
    lines: [
      ["Hey, that's mine!", '...fine.', 'Typical.'],
      ['Give it back!', 'Thief!', 'Unbelievable!'],
      ['POLICE! POLICE!', 'That was my life savings!', "You'll pay for this!"],
    ],
    beats: [{ face: 'confused', anim: 'shrug' }, { face: 'angry', anim: 'stomp' }, { face: 'angry', anim: 'stomp', flee: true }],
  },
  startled: {
    lines: [
      ['Gah!', 'Whoa!', "Don't DO that!"],
      ['AAH! My heart!', 'You scared the life out of me!', 'Who does that?!'],
      ['AAAAAAAAH!', "I'm out of here!", 'Never again!'],
    ],
    beats: [{ face: 'surprised', anim: 'gasp' }, { face: 'surprised', anim: 'jump' }, { face: 'scared', anim: 'jump', flee: true }],
  },
  sad: {
    lines: [
      ['Oh.', "That's... not nice.", 'Okay...'],
      ['*sniff* Why are you like this?', 'That was mine...', "You've ruined everything."],
      ['WAAAAH!', "I'm going home!", 'Nobody loves me!'],
    ],
    beats: [{ face: 'sad', anim: 'shrug' }, { face: 'sad', anim: 'cry' }, { face: 'sad', anim: 'cry', flee: true }],
  },
  bored: {
    lines: [
      ['Uh-huh.', 'Fascinating.', 'Mm.'],
      ['*yawn* Are we done?', 'Please. Stop. Talking.', "I'm losing the will to live."],
      ['Zzzzz...', 'Zzz... snrk... zzz...', 'Zzzzzzzz.'],
    ],
    beats: [{ face: 'sleepy', anim: 'look_around' }, { face: 'sleepy', anim: 'yawn' }, { face: 'sleepy', anim: 'yawn' }],
  },
};

/** An animal's noise and face per tag; from level 2 it jumps back, at 3 it runs off (pain 3 knocks it out). */
export const CREATURE_REACT: Record<ReactionTag, { sound: string; face: Expression }> = {
  disgust: { sound: 'Bleh!', face: 'sad' },
  fear: { sound: 'Eeek!', face: 'scared' },
  pain: { sound: 'Yelp!', face: 'sad' },
  annoyed: { sound: 'Grrr...', face: 'angry' },
  embarrassed: { sound: '...?', face: 'confused' },
  gross_wet: { sound: 'Pfft!', face: 'sad' },
  robbed: { sound: '?!', face: 'angry' },
  startled: { sound: '!!', face: 'surprised' },
  sad: { sound: '*whimper*', face: 'sad' },
  bored: { sound: '*yawn*', face: 'sleepy' },
};

/* ----- the seed set: the Phase 1 demo things ----- */

export const MISCHIEF: readonly MischiefDef[] = [
  {
    id: 'laptop_shock',
    words: ['laptop'],
    label: 'Show {target} something shocking',
    from: 'either',
    victim: 'person',
    player: { gesture: 'point', say: 'Hey {target}! Watch this video!' },
    item: { open: true, light: 'on', effect: 'sparkle', say: '\u26A0 [CENSORED] \u26A0' },
    react: { tag: 'disgust', level: 3 },
    bystanders: { tag: 'disgust', level: 2 },
  },
  {
    id: 'phone_prank',
    words: ['smart phone', 'phone', 'mobile phone', 'cell phone'],
    label: 'Prank call {target}',
    from: 'either',
    victim: 'person',
    player: { say: 'Is your fridge running? Better go catch it!' },
    item: { light: 'on', anim: 'shake', say: 'Ring ring! Ring ring!' },
    react: { tag: 'annoyed', level: 2, line: 'Who IS this?! How did you get this number?!' },
  },
  {
    id: 'piggy_beg',
    words: ['piggy bank'],
    label: 'Beg {target} for change',
    from: 'either',
    victim: 'person',
    player: { gesture: 'shrug', say: 'Spare some change? For the piggy?' },
    item: { anim: 'shake', say: 'Clink clink!' },
    react: { tag: 'robbed', level: 1, line: 'Fine. Take it. Now go away.' },
    outcome: 'coin',
  },
  {
    id: 'sword_threaten',
    words: ['sword', 'knife', 'axe', 'dagger'],
    label: 'Threaten {target}',
    from: 'held',
    victim: 'person',
    player: { gesture: 'point', say: 'Your lunch money. Now.' },
    item: { anim: 'wobble' },
    react: { tag: 'fear', level: 2, line: 'Take it! Take whatever you want!' },
  },
  {
    id: 'cheese_waft',
    words: ['cheese'],
    label: 'Waft cheese at {target}',
    from: 'held',
    victim: 'living',
    player: { gesture: 'wave', say: 'Smell that? Aged 40 years.' },
    item: { effect: 'steam', anim: 'wobble' },
    react: { tag: 'disgust', level: 2, line: 'Ugh! What DIED in there?!' },
  },
  {
    id: 'bread_slap',
    words: ['slice of bread', 'bread'],
    label: 'Bread {target}',
    from: 'held',
    victim: 'person',
    player: { gesture: 'wave', say: '*slap*' },
    launch: 'slice of bread',
    react: { tag: 'embarrassed', level: 2, line: 'Did... did you just BREAD me?' },
  },
  {
    id: 'toast_crumbs',
    words: ['toast'],
    label: 'Shower {target} in crumbs',
    from: 'held',
    victim: 'living',
    player: { say: '*CRUNCH* *CRUNCH* *CRUNCH*' },
    item: { effect: 'dust' },
    hit: 'dust',
    react: { tag: 'annoyed', level: 1, line: 'Could you NOT eat at me?' },
  },
  {
    id: 'burnt_toast_soot',
    words: ['burnt toast'],
    label: 'Blow soot at {target}',
    from: 'held',
    victim: 'person',
    player: { say: '*fwoooo*' },
    item: { effect: 'smoke' },
    hit: 'smoke',
    react: { tag: 'disgust', level: 1, line: '*cough* *cough* Is something on FIRE?' },
  },
  {
    id: 'toaster_fire',
    words: ['toaster'],
    label: 'Fire toast at {target}',
    from: 'either',
    victim: 'living',
    player: { gesture: 'point', say: 'Toaster! Fire!' },
    item: { anim: 'hop', effect: 'smoke', say: 'PA-CHUNK!' },
    launch: 'toast',
    react: { tag: 'pain', level: 1, line: 'OW! Hot bread to the face!' },
  },
  {
    id: 'fridge_milk',
    words: ['refrigerator', 'fridge'],
    label: 'Lob old milk at {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'point', say: 'Best before... last year!' },
    item: { open: true, light: 'on' },
    launch: 'milk',
    hit: 'drip',
    react: { tag: 'gross_wet', level: 2, line: "It's CHUNKY! Why is it CHUNKY?!" },
  },
  {
    id: 'lamp_blind',
    words: ['lamp', 'desk lamp', 'flashlight', 'torch'],
    label: 'Shine {item} in {target}\u2019s eyes',
    from: 'either',
    victim: 'person',
    player: { say: 'Interrogation time. Where were you last night?' },
    item: { light: 'on', effect: 'sparkle' },
    react: { tag: 'startled', level: 1, line: 'AAH! My retinas!' },
  },
  {
    id: 'candle_wish',
    words: ['candle', 'birthday candle'],
    label: 'Blow out the candle on {target}\u2019s wish',
    from: 'either',
    victim: 'person',
    player: { say: 'Make a wish! ...*FWOO* Too slow!' },
    item: { light: 'off', effect: 'smoke' },
    react: { tag: 'sad', level: 2, line: 'I was wishing for a friend...' },
  },
  {
    id: 'lantern_spooky',
    words: ['lantern'],
    label: 'Do the spooky face at {target}',
    from: 'held',
    victim: 'living',
    player: { gesture: 'arms_up', say: 'OooOOOooo... I am the ghost of bad decisions...' },
    item: { light: 'on', anim: 'wobble' },
    react: { tag: 'fear', level: 3 },
  },
  {
    id: 'magnet_fillings',
    words: ['magnet'],
    label: 'Yank {target}\u2019s fillings',
    from: 'held',
    victim: 'person',
    player: { gesture: 'point' },
    item: { anim: 'shake', effect: 'sparks', say: 'VWOOOMMM' },
    react: { tag: 'pain', level: 2, line: 'OW! My fillings! MY FILLINGS!' },
  },
  {
    id: 'nail_poke',
    words: ['nail', 'pin', 'needle', 'thumbtack'],
    label: 'Poke {target} with {item}',
    from: 'held',
    victim: 'living',
    player: { gesture: 'point', say: '*poke*' },
    react: { tag: 'pain', level: 1, line: 'OW! Was that a NAIL?!' },
  },
  {
    id: 'dog_sic',
    words: ['dog', 'puppy', 'wolf'],
    label: 'Set the {item} on {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'point', say: "Sic 'em!" },
    item: { anim: 'hop', say: 'GRRRR... WOOF WOOF!' },
    react: { tag: 'fear', level: 3, line: 'Call it off! CALL IT OFF!' },
  },
  {
    id: 'cat_judge',
    words: ['cat', 'tabby', 'kitten'],
    label: 'Have the {item} judge {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'point', say: 'Look at them, {item}. Look at them.' },
    item: { say: '...' },
    react: { tag: 'embarrassed', level: 2, line: 'Why is it staring at me like that?!' },
  },
  {
    id: 'snake_dangle',
    words: ['snake', 'python', 'cobra'],
    label: 'Dangle the {item} at {target}',
    from: 'either',
    victim: 'person',
    player: { say: 'He just wants a hug!' },
    item: { anim: 'wobble', say: 'Hssssss!' },
    react: { tag: 'fear', level: 3, line: 'NOPE! NOPE! NOPE!' },
  },
  {
    id: 'spider_flick',
    words: ['spider', 'tarantula', 'cockroach'],
    label: 'Flick a {item} at {target}',
    from: 'either',
    victim: 'person',
    player: { gesture: 'wave', say: 'Catch!' },
    launch: 'spider',
    react: { tag: 'fear', level: 3, line: 'GET IT OFF! GET IT OFF!' },
  },
  {
    id: 'goldfish_slap',
    words: ['goldfish', 'fish'],
    label: 'Slap {target} with a fish',
    from: 'held',
    victim: 'person',
    player: { gesture: 'wave', say: '*SPLAT*' },
    launch: 'goldfish',
    hit: 'water_spray',
    react: { tag: 'gross_wet', level: 2, line: 'Did you just FISH me?!' },
  },
  {
    id: 'duck_honk',
    words: ['duck', 'goose'],
    label: 'Have the {item} honk at {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'point', say: 'Get them!' },
    item: { anim: 'flap', say: 'HONK! HONK! HOOONK!' },
    react: { tag: 'startled', level: 2, line: 'Not the duck! Anything but the duck!' },
  },
  {
    id: 'dragon_sneeze',
    words: ['dragon'],
    label: 'Make the {item} sneeze on {target}',
    from: 'near',
    victim: 'living',
    player: { gesture: 'point', say: 'Bless you!' },
    item: { anim: 'roar', effect: 'fire', say: 'AH... AH... ACHOO!' },
    hit: 'smoke',
    react: { tag: 'pain', level: 2, line: 'My EYEBROWS! Where are my eyebrows?!' },
  },
  {
    id: 'bucket_dump',
    words: ['bucket', 'pail', 'watering can'],
    label: 'Slosh {item} over {target}',
    from: 'held',
    victim: 'living',
    player: { gesture: 'wave', say: 'Ice bucket challenge!' },
    item: { anim: 'wobble' },
    hit: 'water_spray',
    react: { tag: 'gross_wet', level: 3 },
  },
  {
    id: 'cup_splash',
    words: ['cup', 'mug', 'glass'],
    label: 'Splash your drink at {target}',
    from: 'held',
    victim: 'living',
    player: { say: 'Oops! Butterfingers.' },
    hit: 'water_spray',
    react: { tag: 'gross_wet', level: 2 },
  },
  {
    id: 'bottle_spit_take',
    words: ['bottle', 'water bottle'],
    label: 'Do a spit-take at {target}',
    from: 'held',
    victim: 'person',
    player: { gesture: 'laugh', say: '*PFFFFT*' },
    hit: 'water_spray',
    react: { tag: 'gross_wet', level: 2, line: "It's in my MOUTH! It's in my MOUTH!" },
  },
  {
    id: 'puddle_splash',
    words: ['puddle'],
    label: 'Splash {target} with puddle water',
    from: 'near',
    victim: 'living',
    player: { gesture: 'stomp', say: '*SPLOOSH*' },
    item: { effect: 'water_spray' },
    hit: 'drip',
    react: { tag: 'gross_wet', level: 1 },
  },
  {
    id: 'snowball_pelt',
    words: ['snowball'],
    label: 'Pelt {target} with snow',
    from: 'held',
    victim: 'living',
    player: { gesture: 'wave' },
    launch: 'snowball',
    hit: 'snow',
    react: { tag: 'startled', level: 2, line: 'COLD! COLD COLD COLD!' },
  },
  {
    id: 'paper_cut',
    words: ['paper', 'letter', 'envelope', 'newspaper'],
    label: 'Give {target} a paper cut',
    from: 'held',
    victim: 'person',
    player: { gesture: 'point', say: '*fffft*' },
    react: { tag: 'pain', level: 1, line: 'OW! A paper cut! The WORST kind!' },
  },
  {
    id: 'declaration_lecture',
    words: ['declaration of independence', 'book', 'scroll'],
    label: 'Read {target} the fine print',
    from: 'either',
    victim: 'person',
    player: { gesture: 'think', say: '...and furthermore, regarding the tax on tea, clause forty-seven...' },
    react: { tag: 'bored', level: 3 },
  },
  {
    id: 'chocolates_psych',
    words: ['box of chocolates', 'chocolate', 'candy'],
    label: 'Offer {target} a chocolate (psych)',
    from: 'either',
    victim: 'person',
    player: { gesture: 'laugh', say: 'Want one? ...PSYCH! *munch*' },
    item: { anim: 'bounce' },
    react: { tag: 'robbed', level: 2, line: 'You absolute MONSTER.' },
  },
  {
    id: 'jacket_flex',
    words: ['leather jacket', 'jacket'],
    label: 'Flex on {target}',
    from: 'either',
    victim: 'person',
    player: { gesture: 'hands_on_hips', say: 'Real leather. Bet you could never.' },
    item: { effect: 'sparkle' },
    react: { tag: 'embarrassed', level: 1, line: "...it's a nice jacket." },
  },
  {
    id: 'camcorder_viral',
    words: ['camcorder', 'camera', 'video camera'],
    label: 'Film {target}\u2019s worst moment',
    from: 'held',
    victim: 'person',
    player: { say: 'This is going VIRAL.' },
    item: { light: 'on', say: 'REC \u25CF' },
    react: { tag: 'embarrassed', level: 2, line: 'Delete that! DELETE THAT!' },
  },
  {
    id: 'package_tick',
    words: ['package', 'parcel', 'present', 'gift'],
    label: 'Give {target} a ticking package',
    from: 'either',
    victim: 'person',
    player: { say: 'Special delivery! Just for you!' },
    item: { anim: 'shake', say: '*tick... tick... tick...*' },
    react: { tag: 'fear', level: 3, line: 'WHY IS IT TICKING?!' },
  },
  {
    id: 'mailbox_snoop',
    words: ['mailbox', 'letterbox'],
    label: 'Read {target}\u2019s mail out loud',
    from: 'near',
    victim: 'person',
    player: { gesture: 'laugh', say: '"Dear diary, today I cried at a sandwich..."' },
    item: { open: true },
    react: { tag: 'embarrassed', level: 3, line: "THAT'S PRIVATE!" },
  },
  {
    id: 'button_selfdestruct',
    words: ['button (mechanical)', 'button', 'big red button'],
    label: 'Tell {target} that was the self-destruct',
    from: 'near',
    victim: 'person',
    player: { gesture: 'shrug', say: 'Oops. Self-destruct. Ten seconds.' },
    item: { anim: 'pulse', effect: 'sparks', say: '*beep*' },
    react: { tag: 'fear', level: 2, line: 'WHAT DID YOU DO?!' },
  },
  {
    id: 'lever_ominous',
    words: ['lever'],
    label: 'Pull the lever (ominously) at {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'wink', say: 'Bye bye!' },
    item: { anim: 'wobble', say: '*CLUNK*' },
    react: { tag: 'startled', level: 2, line: '...wait, what does that lever do?!' },
  },
  {
    id: 'car_honk',
    words: ['car', 'dump truck', 'truck', 'bus', 'scooter'],
    label: 'Honk at {target}',
    from: 'near',
    victim: 'living',
    item: { anim: 'bounce', light: 'on', say: 'HOOOOOONK!' },
    react: { tag: 'startled', level: 3 },
  },
  {
    id: 'fountain_splash',
    words: ['fountain'],
    label: 'Splash {target} from the fountain',
    from: 'near',
    victim: 'living',
    player: { gesture: 'wave', say: 'Make a wish!' },
    item: { effect: 'water_spray' },
    hit: 'water_spray',
    react: { tag: 'gross_wet', level: 2 },
  },
  {
    id: 'well_curse',
    words: ['well', 'wishing well'],
    label: 'Wish for {target} to trip',
    from: 'near',
    victim: 'person',
    player: { gesture: 'think', say: 'I wish {target} would trip over nothing.' },
    item: { effect: 'sparkle' },
    react: { tag: 'embarrassed', level: 1, line: 'Who put that there?!' },
    outcome: 'trip',
  },
  {
    id: 'baby_wail',
    words: ['baby'],
    label: 'Make the baby wail at {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'point', say: 'That one, baby. Get them.' },
    item: { anim: 'cry', say: 'WAAAAAAAAAH!' },
    react: { tag: 'annoyed', level: 2, line: 'Make it STOP!' },
  },
  {
    id: 'dolly_stare',
    words: ['dolly', 'doll', 'puppet'],
    label: 'Have the {item} stare at {target}',
    from: 'near',
    victim: 'person',
    player: { gesture: 'point', say: 'She likes you.' },
    item: { anim: 'wave', say: '...play with me...' },
    react: { tag: 'fear', level: 2, line: 'Why is it LOOKING at me?!' },
  },
  {
    id: 'ash_blow',
    words: ['ash', 'dust', 'flour'],
    label: 'Blow {item} in {target}\u2019s face',
    from: 'either',
    victim: 'living',
    player: { say: '*fwoooo*' },
    item: { effect: 'dust' },
    hit: 'dust',
    react: { tag: 'disgust', level: 1, line: '*cough* *cough* RUDE!' },
  },
  {
    id: 'watermelon_seeds',
    words: ['watermelon'],
    label: 'Spit seeds at {target}',
    from: 'either',
    victim: 'person',
    player: { say: 'Ptoo! Ptoo! Ptoo!' },
    hit: 'drip',
    react: { tag: 'gross_wet', level: 1, line: 'Was that a SEED?!' },
  },
  {
    id: 'hat_swat',
    words: ['hat', 'cap', 'sombrero'],
    label: 'Swat {target} with {item}',
    from: 'held',
    victim: 'living',
    player: { gesture: 'wave', say: 'Shoo! Shoo!' },
    item: { anim: 'wobble' },
    react: { tag: 'annoyed', level: 1, line: 'Hey! I am NOT a fly!' },
  },
];

/* ----- building the steps ----- */

const PEOPLE = new Set(['human', 'humanoid']);
const CREATURES = new Set(['animal']);

/** What a thing is called on a button (the same as the action buttons'): its label, lower case unless a name. */
function nameOf(e: Entity): string {
  const l = (e.label || e.word).trim();
  return l === e.word || l.toLowerCase() === e.word.toLowerCase() ? l.toLowerCase() : l;
}

const flags = (engine: Engine, e: Entity): readonly string[] => engine.props(e)?.flags ?? [];
const awake = (engine: Engine, e: Entity) => flags(engine, e).includes('alive') && e.state.knocked_out !== true && e.state.asleep !== true;

/** The class a victim is in, or null when it can't be one (the player's own body, a thing held, one knocked out). */
function classOf(engine: Engine, e: Entity): 'person' | 'creature' | 'thing' | null {
  if (e.id === PLAYER_BODY || e.local || e.hidden) return null;
  if (PEOPLE.has(e.kind)) return awake(engine, e) ? 'person' : null;
  if (CREATURES.has(e.kind)) return awake(engine, e) ? 'creature' : null;
  return e.parent ? null : 'thing';
}

function fits(want: VictimClass, got: 'person' | 'creature' | 'thing'): boolean {
  if (want === 'any') return true;
  if (want === 'living') return got !== 'thing';
  return want === got;
}

/** A stable pick from a list (FNV-1a over the key): the same victim, item and tag say the same line every time. */
function pickOf<T>(list: readonly T[], key: string): T {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return list[h % list.length];
}

const fill = (s: string, target: string, item: string) => s.replace(/\{target\}/g, target).replace(/\{item\}/g, item);

/** Whether the library's verb binds on these roles. */
const binds = (engine: Engine, verb: string, roles: Record<string, string>): boolean => {
  const p = engine.programs.choose(engine, verb, roles);
  return !!p && Object.keys(p.roles).every((r) => r in roles);
};

/** Away from the player, on wings or on foot: `far` runs off and turns to glare back (the command's touch keeps
 *  idle life off them for a while, so they keep away), `near` jumps back. The player is named directly (the library's
 *  `avoid` and `recoil` take any entity as `target`; the player is no entity unless a body stands in for them). */
function away(engine: Engine, v: Entity, dist: 'far' | 'near'): Step2[] {
  const wings = familyHas(v, 'wing');
  const feet = !!anchorSetOf(v)?.set.list.some((a) => a.type === 'foot');
  if (!wings && !feet) return [{ op: 'anim', id: v.id, name: 'shake', times: 2 }];
  const style = wings ? 'fly' : dist === 'far' ? 'walk' : 'hop';
  const out: Step2[] = [{ op: 'move', id: v.id, to: { rel: 'away', of: 'player', dist }, speed: 'run', style }];
  if (dist === 'far') out.push({ op: 'set', id: v.id, face: 'player', expression: 'angry' });
  return out;
}

function familyHas(e: Entity, kind: string): boolean {
  const fig = figureOfEntity(e);
  return !!fig && [...partKinds(fig).values()].some((k) => k.kind === kind);
}

/** How the victim takes it, by class, tag and level; `key` picks the line; `line` overrides it; a person turns to
 *  `faceTo` first (the player, or for a bystander the victim). */
export function reactionSteps(engine: Engine, v: Entity, tag: ReactionTag, level: Level, key: string, line?: string, delay = 0, faceTo = 'player'): Step2[] {
  const cls = classOf(engine, v);
  const at = delay ? { delay } : {};
  if (cls === 'person') {
    const r = PERSON_REACT[tag];
    const beat = r.beats[level - 1];
    const text = line ?? pickOf(r.lines[level - 1], `${key}|${v.id}|${tag}`);
    const out: Step2[] = [{ op: 'set', id: v.id, face: faceTo, expression: beat.face, ...at }];
    const now: Step2[] = [{ op: 'say', id: v.id, text, dur: 2.4, ...at }];
    if (beat.anim) now.push({ op: 'anim', id: v.id, name: beat.anim, ...at });
    if (beat.fx) now.push({ op: 'effect', name: beat.fx, id: v.id, dur: 2, ...at });
    out.push({ op: 'par', do: now });
    if (beat.verb) {
      if (binds(engine, beat.verb, { self: v.id })) out.push({ op: 'call', verb: beat.verb, roles: { self: v.id } });
      // hands up and backing off a step
      if (beat.verb === 'hands_up') out.push({ op: 'move', id: v.id, to: { rel: 'away', of: 'player', dist: 'close' }, speed: 'slow', style: 'walk' });
    }
    if (beat.ko) out.push({ op: 'set', id: v.id, state: { knocked_out: true }, dur: 0.6 });
    if (beat.flee) out.push(...away(engine, v, 'far'));
    return out;
  }
  if (cls === 'creature') {
    const r = CREATURE_REACT[tag];
    const out: Step2[] = [{ op: 'par', do: [{ op: 'set', id: v.id, expression: r.face }, { op: 'say', id: v.id, text: r.sound, dur: 1.6 }, { op: 'anim', id: v.id, name: 'shake' }] }];
    if (delay) out.unshift({ op: 'wait', dur: delay });
    if (tag === 'pain' && level === 3) out.push({ op: 'set', id: v.id, state: { knocked_out: true }, dur: 0.6 });
    else if (level >= 2) out.push(...away(engine, v, level === 3 ? 'far' : 'near'));
    return out;
  }
  // a thing: it wobbles, and at full strength falls over
  return [{ op: 'anim', id: v.id, name: level === 3 ? 'fall_over' : 'wobble', ...at }];
}

/** People near the victim who see it happen (not the player, the victim or the item), nearest first, at most two. */
function bystanders(engine: Engine, v: Entity, item: Entity): Entity[] {
  const w = engine.world;
  const at = w.worldPos(v);
  return w
    .list()
    .filter((e) => e.id !== v.id && e.id !== item.id && classOf(engine, e) === 'person')
    .map((e) => ({ e, d: Math.hypot(w.worldPos(e)[0] - at[0], w.worldPos(e)[2] - at[2]) }))
    .filter((x) => x.d <= 5)
    .sort((a, b) => a.d - b.d || (a.e.id < b.e.id ? -1 : 1))
    .slice(0, 2)
    .map((x) => x.e);
}

/** The steps of one mischief: `item` the thing used, `v` the victim. The player never moves: their part is a gesture
 *  and a line where they stand. */
export function mischiefSteps(engine: Engine, def: MischiefDef, item: Entity, v: Entity): Step2[] {
  const tName = nameOf(v);
  const iName = nameOf(item);
  const i = item.id;
  const out: Step2[] = [];
  // the player's part and the item's, together
  const go: Step2[] = [];
  if (def.player?.gesture) go.push({ op: 'anim', id: 'player', name: def.player.gesture });
  if (def.player?.say) go.push({ op: 'say', id: 'player', text: fill(def.player.say, tName, iName), dur: 2.4 });
  const it = def.item;
  if (it?.anim) go.push({ op: 'anim', id: i, name: it.anim });
  if (it?.effect) go.push({ op: 'effect', name: it.effect, id: i, dur: 2 });
  if (it?.say) go.push({ op: 'say', id: i, text: fill(it.say, tName, iName), dur: 2.2 });
  if (it?.open) out.push({ op: 'if', cond: { has: i, anchor: 'hinge' }, then: [{ op: 'pick', as: 'lid', from: `${i}@hinge`, by: 'primary' }, { op: 'operate', id: i, part: 'lid', to: 'open', dur: 0.5 }] });
  if (it?.light) go.push({ op: 'each', in: `${i}@light`, as: 'lamp', do: [{ op: 'operate', id: i, part: 'lamp', to: it.light }] });
  if (go.length) out.push({ op: 'par', do: go });
  // the victim turns to see; something flies at them; it lands
  if (def.launch) {
    out.push(
      { op: 'spawn', ref: 'mischief_shot', word: def.launch, at: { anchor: `${i}@top` }, scale: 0.8 },
      { op: 'move', id: 'mischief_shot', to: { anchor: `${v.id}@head`, alt: [`${v.id}@top`] }, style: 'arc', speed: 'run' },
      { op: 'remove', id: 'mischief_shot', how: 'pop' },
    );
  }
  if (def.hit) out.push({ op: 'effect', name: def.hit, id: v.id, dur: 1.5 });
  // the reaction, and those who saw it
  const key = def.id;
  const mine = reactionSteps(engine, v, def.react.tag, def.react.level, key, def.react.line ? fill(def.react.line, tName, iName) : undefined);
  const seen = def.bystanders ? bystanders(engine, v, item) : [];
  if (seen.length && def.bystanders) {
    const b = def.bystanders;
    // the victim's look and line beside the bystanders' (each a little later); the victim's gagging and running off come after
    const theirs = seen.map((e, n): Step2 => ({ op: 'par', do: reactionSteps(engine, e, b.tag, b.level, key, undefined, 0.5 + 0.4 * n, v.id).filter((s) => s.op !== 'call') }));
    out.push({ op: 'par', do: [...mine.slice(0, 2), ...theirs] }, ...mine.slice(2));
  } else out.push(...mine);
  // what comes of it
  if (def.outcome === 'coin' && classOf(engine, v) === 'person') {
    out.push(
      { op: 'spawn', ref: 'mischief_coin', word: 'penny', at: { anchor: `${v.id}@hand:r`, alt: [`${v.id}@top`] } },
      { op: 'move', id: 'mischief_coin', to: { anchor: `${i}@slot`, alt: [`${i}@top`] }, style: 'arc', speed: 'walk' },
      { op: 'par', do: [{ op: 'remove', id: 'mischief_coin', how: 'fade' }, { op: 'say', id: i, text: 'Clink!', dur: 1 }, { op: 'anim', id: i, name: 'bounce' }] },
    );
  }
  if (def.outcome === 'trip' && classOf(engine, v) === 'person') out.push({ op: 'anim', id: v.id, name: 'fall_over' });
  return out;
}

/* ----- which mischief fits now ----- */

export interface Mischief {
  /** The button ("Show woman something shocking"). */
  label: string;
  /** The command's text, for the log ("i show the woman something shocking"). */
  text: string;
  steps: Step2[];
  /** How good a pick it is, for ranking against the other buttons (0.6 to 0.75). */
  score: number;
  /** The entry it came from, and who it is done to. */
  id: string;
  victim: string;
}

const BY_WORD = new Map<string, MischiefDef[]>();
for (const d of MISCHIEF) for (const w of d.words) BY_WORD.set(w, [...(BY_WORD.get(w) ?? []), d]);

/** The entries for an item's word (its label too: "tabby" is a cat drawn as one). */
export function mischiefDefsFor(e: Entity): MischiefDef[] {
  return BY_WORD.get(e.word.toLowerCase()) ?? BY_WORD.get(nameOf(e)) ?? [];
}

/** The nearest one of a class within `r` metres of `from` (not the item, not the player), ties to the lower id. */
function nearestVictim(engine: Engine, want: VictimClass, from: Entity | null, r: number, not: string): Entity | undefined {
  const w = engine.world;
  const at = from ? w.worldPos(from) : w.player.pos;
  let best: Entity | undefined;
  let bd = r;
  for (const e of w.entities.values()) {
    if (e.id === not) continue;
    const c = classOf(engine, e);
    // a thing is only a victim when looked at
    if (!c || c === 'thing' || !fits(want, c)) continue;
    const q = w.worldPos(e);
    const d = Math.hypot(q[0] - at[0], q[2] - at[2]);
    if (d < bd || (d === bd && best && e.id < best.id)) {
      bd = d;
      best = e;
    }
  }
  return best;
}

/**
 * The best mischief for what the player holds (`held`) and looks at (`target`), or null when none fits.
 * Deterministic: the same world gives the same pick, label and steps.
 *
 *  - holding an item with an entry: done to what they look at, when it is the entry's kind of victim; looking at
 *    nothing, to the nearest such within 4 m;
 *  - else, looking at an item lying near them that has an entry (a car, a dog, a laptop on the table): done to the
 *    nearest victim within 8 m of it.
 */
export function mischiefFor(engine: Engine, held: Entity | undefined, target: Entity | undefined): Mischief | null {
  const tries: Array<{ item: Entity; defs: MischiefDef[]; victim: (d: MischiefDef) => Entity | undefined }> = [];
  if (held) {
    const defs = mischiefDefsFor(held).filter((d) => d.from !== 'near');
    tries.push({
      item: held,
      defs,
      victim: (d) => {
        if (target && target.id !== held.id) {
          const c = classOf(engine, target);
          return c && fits(d.victim, c) ? target : undefined;
        }
        return nearestVictim(engine, d.victim, null, 4, held.id);
      },
    });
  }
  if (target && target.id !== held?.id && !target.hidden && !target.local) {
    const defs = mischiefDefsFor(target).filter((d) => d.from !== 'held');
    tries.push({ item: target, defs, victim: (d) => nearestVictim(engine, d.victim, target, 8, target.id) });
  }
  for (const t of tries) {
    for (const d of t.defs) {
      const v = t.victim(d);
      if (!v || v.id === t.item.id) continue;
      const tName = nameOf(v);
      const label = fill(d.label, tName, nameOf(t.item));
      return { label, text: `i ${label.charAt(0).toLowerCase()}${label.slice(1)}`, steps: mischiefSteps(engine, d, t.item, v), score: 0.6 + 0.05 * d.react.level, id: d.id, victim: v.id };
    }
  }
  return null;
}
