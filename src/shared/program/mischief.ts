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
 * Direct entries (`DIRECT_MISCHIEF`, `DirectMischiefDef`) need no item: they key on who is looked at (`on`: an adult
 * person, an animal), say where the player's arm swings to (`zone`), and may have the victim get the player back
 * (`retaliate`). Anything done to a person by one needs an adult (`isAdult`): children only ever get the mild item
 * ones, and the mild acts themed to what they are (`kinds`: a baby is tickled, its nose booped).
 *
 * Every entry is something the player does with their own body or what they hold (universal rule 23): a creature
 * is never a button's performer ("make the baby wail", "set the dog on them"); what it does is the reaction to what
 * the player did to it (spanked, the baby wails). A creature used as an item is done with it held.
 *
 * `MISCHIEF` is the hand-written seed set for the Phase 1 demo things. Nothing is ever actually shown: a shocking
 * screen is a censor glow, and the joke is the reactions.
 */
import { hasWater, isLiquidContainer } from '../sim/liquids';
import { z } from 'zod';
import type { Entity, Vec3 } from '../types';
import type { Engine } from '../engine/index';
import type { Step2 } from './schema';
import { ANIM, EFFECTS } from '../schema';
import { EXPRESSIONS, GESTURES, type Expression, type Gesture } from '../gestures';
import { PLAYER_BODY } from '../engine/body';
import { figureOfEntity } from '../engine/transform';
import { partKinds } from '../figure/kinds';
import { anchorSetOf, pointOf, resolveRef } from './rel';
import { renderHeight } from '../engine/sizing';
import { containedFlame } from '../sim/reactions';
import { outOfService } from '../sim/appliances';
import { isHandTool } from '../engine/tool';
import type { Props } from '../props/schema';

/* ----- the data format ----- */

/** What a mischief sets off in its victim. */
export const REACTION_TAGS = ['disgust', 'fear', 'pain', 'annoyed', 'embarrassed', 'gross_wet', 'robbed', 'startled', 'sad', 'bored', 'offended', 'delight'] as const;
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
/** Where flying bits start: the player's mouth (spat, blown, sneezed), the item (sloshed, flicked, crumbled), or
 *  the player's hip (a fart's cloud). */
export const SHOT_FROM = ['mouth', 'item', 'hip'] as const;
/**
 * Bits that fly from the player (or the item) to the victim and pop there: seeds spat, a drink sloshed, a puff of
 * ash. Every entry with a `hit` and no `launch` or contact has some: written here, or by default from the hit
 * (`shotFor`), so nothing lands on anyone without something visibly getting there first.
 */
const ShotSchema = z
  .object({
    word: Word,
    from: z.enum(SHOT_FROM),
    /** How many, one after another (a volley of seeds). */
    n: z.number().int().min(1).max(5).optional(),
    scale: z.number().min(0.2).max(5).optional(),
    /** Where on the victim they land (spitting at someone's feet). */
    at: z.enum(['head', 'foot']).optional(),
  })
  .strict();
export type Shot = z.infer<typeof ShotSchema>;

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
    /** Whether the item must be held, looked at (lying near: a car, a dog), or either. A hand tool (engine/tool.ts:
     *  what can be carried and has no control of its own) is always held, whatever this says. */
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
    /** Small bits that fly at the victim (default: from the hit). */
    shot: ShotSchema.optional(),
    /** An effect on the victim when it lands (a splash, smoke). */
    hit: z.enum(EFFECTS).optional(),
    /** It sets the victim alight for real (the kernel's fire): a flammable thing burns and spreads; a person's hair
     *  catches and they run, pat themselves out and glare; an animal's tail, and it bolts. The item's flame is lit
     *  first, and an ember flies from it. Any victim class: a thing only when it can burn. */
    ignite: z.literal(true).optional(),
    /** The button for a person or an animal, when it is not `label` ("Set {target}'s hair on fire"). */
    labels: z.object({ person: Text.optional(), creature: Text.optional() }).strict().optional(),
    /** The reaction it sets off, and the victim's line when the pool's won't do the joke. */
    react: ReactSchema.extend({ line: Text.optional() }).strict(),
    outcome: z.enum(OUTCOMES).optional(),
    /** How people near the victim take it (they saw the screen too). */
    bystanders: ReactSchema.optional(),
  })
  .strict();
export type MischiefDef = z.infer<typeof MischiefDefSchema>;

/** Where on the victim the player's arm goes in a direct mischief (no chest: nothing there is ever a target). */
export const ZONES = ['head', 'face', 'hip', 'temple', 'tail'] as const;
/** How a victim gets the player back after: marches up and slaps them, or shoves them. */
export const RETALIATE = ['slap', 'shove'] as const;

/**
 * A mischief done to whoever is looked at with no item ("Smack her ass", "Moon the dog"): keyed by the target's
 * class (`on`), not an item. Texts may say `{target}` (their name) and `{their}` (her, his or their, from their
 * word). Anything that can be done to a person needs an adult (`needs.adult`, checked by the schema): children are
 * never the target of one.
 */
export const DirectMischiefSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    /** The library verb a typed command calls it by (`call smack_butt {self, target}`): verbs-react.ts. */
    verb: z.string().regex(/^[a-z][a-z_]{1,30}$/),
    /** Who it is done to: an adult person, an animal, or either. */
    on: z.enum(['person', 'creature', 'living']),
    needs: z.object({ adult: z.literal(true).optional() }).strict().optional(),
    /** Themed to what the victim is (universal rule 23): only for these words (a baby, a dog, a fairy), matched
     *  against its word and label. A person's themed act is mild and is for that kind of person whatever its age. */
    kinds: z.array(Word).min(1).max(8).optional(),
    /** Offered on the button only while the player looks at that part of them (`butt`: their behind, from the
     *  back, below the waist and above the thighs: `lookZone`), and never anywhere else on them. */
    look: z.literal('butt').optional(),
    label: Text,
    /** Where the player's arm swings to on the victim (they do it from where they stand). */
    zone: z.enum(ZONES).optional(),
    /** The player's part: turn their back first (`spin`), lick a finger first (`lick`), a gesture, a line, a
     *  cartoon censor bar (a sparkle and a bleeped sign), an effect on them. */
    player: z
      .object({
        spin: z.literal(true).optional(),
        lick: z.literal(true).optional(),
        gesture: z.enum(GESTURES as [Gesture, ...Gesture[]]).optional(),
        say: Text.optional(),
        censor: z.literal(true).optional(),
        effect: z.enum(EFFECTS).optional(),
      })
      .strict(),
    /** A thing of this word flies from the player at the victim's head and pops there. */
    launch: Word.optional(),
    /** A thing of this word is taken from the victim's mouth into the player's hand (a baby's dummy), and is gone. */
    takes: Word.optional(),
    /** Small bits that fly at the victim (default: from the hit, when nothing is in contact). */
    shot: ShotSchema.optional(),
    /** An effect on the victim as it lands. */
    hit: z.enum(EFFECTS).optional(),
    /** A yelp the moment it lands (they jump), before they whirl round to react. */
    yelp: Text.optional(),
    react: ReactSchema.extend({ line: Text.optional() }).strict(),
    /** An animal's own take: its noise, and how hard it takes it. */
    creature: z.object({ sound: Text, level: LevelSchema.optional() }).strict().optional(),
    /** They get the player back before they storm off. */
    retaliate: z.enum(RETALIATE).optional(),
    bystanders: ReactSchema.optional(),
  })
  .strict()
  .refine((d) => d.on === 'creature' || d.needs?.adult === true || !!d.kinds?.length, { message: 'anything done to a person needs an adult (or is themed to a kind)', path: ['needs'] });
export type DirectMischiefDef = z.infer<typeof DirectMischiefSchema>;

/** Every problem with a set of entries (item entries, and direct ones: those with `on`): schema errors by entry,
 *  and ids given twice. */
export function checkMischief(defs: readonly unknown[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  defs.forEach((d, i) => {
    const direct = !!d && typeof d === 'object' && 'on' in d;
    const r = direct ? DirectMischiefSchema.safeParse(d) : MischiefDefSchema.safeParse(d);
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
  /** A hand wipes their face (something wet landed on it). */
  wipe?: true;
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
    beats: [{ face: 'angry', anim: 'jump' }, { face: 'angry', anim: 'stomp' }, { face: 'surprised', anim: 'wobble', ko: true }],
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
    beats: [{ face: 'surprised', anim: 'shake', wipe: true }, { face: 'sad', anim: 'shake', fx: 'drip', wipe: true }, { face: 'sad', anim: 'cry', fx: 'drip', flee: true }],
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
  offended: {
    lines: [
      ['Excuse me?!', 'Wow. Okay.', 'I beg your PARDON?'],
      ['Well I NEVER!', 'How RUDE!', 'Were you raised in a BARN?!'],
      ['How DARE you!', 'Keep your hands to yourself, creep!', 'Try that again and you lose the hand!', 'You absolute PIG!'],
    ],
    beats: [{ face: 'angry', anim: 'gasp' }, { face: 'angry', anim: 'hands_on_hips' }, { face: 'angry', anim: 'stomp', flee: true }],
  },
  delight: {
    lines: [
      ['Hee hee!', 'Heh!', '*giggle*'],
      ['Hee hee hee! Stop it!', 'Ahaha! Again!', '*giggle giggle*'],
      ["AHAHAHA! I can't breathe!", '*shrieks of laughter*', 'HAHAHA! STOP! No, more!'],
    ],
    beats: [{ face: 'happy', anim: 'laugh' }, { face: 'laughing', anim: 'laugh', fx: 'hearts' }, { face: 'laughing', anim: 'laugh', fx: 'hearts' }],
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
  offended: { sound: 'Hmph!', face: 'angry' },
  delight: { sound: '*happy wriggle*', face: 'happy' },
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
    shot: { word: 'toast', from: 'mouth', n: 3, scale: 0.3 },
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
    id: 'candle_ignite',
    words: ['candle', 'birthday candle'],
    label: 'Set {target} on fire',
    labels: { person: 'Set {target}\u2019s hair on fire', creature: 'Set the {target}\u2019s tail on fire' },
    from: 'either',
    victim: 'any',
    ignite: true,
    player: { gesture: 'point', say: 'Ooh, pretty... *fwump*' },
    item: { light: 'on', effect: 'sparkle' },
    react: { tag: 'pain', level: 2, line: 'You MANIAC! That was my GOOD hair!' },
    bystanders: { tag: 'fear', level: 1 },
  },
  {
    id: 'candle_wish',
    words: ['candle', 'birthday candle'],
    label: 'Blow out the candle on {target}\u2019s wish',
    from: 'either',
    victim: 'person',
    player: { say: 'Make a wish! ...*FWOO* Too slow!' },
    item: { light: 'off', effect: 'smoke' },
    react: { tag: 'sad', level: 2, line: 'I was wishing for a pony...' },
  },
  {
    id: 'lantern_ignite',
    words: ['lantern', 'lighter'],
    label: 'Set {target} on fire',
    labels: { person: 'Set {target}\u2019s hair on fire', creature: 'Set the {target}\u2019s tail on fire' },
    from: 'held',
    victim: 'any',
    ignite: true,
    player: { gesture: 'laugh', say: 'Burn, baby, burn!' },
    item: { light: 'on', anim: 'wobble' },
    react: { tag: 'pain', level: 2, line: 'WHO SETS PEOPLE ON FIRE?!' },
    bystanders: { tag: 'fear', level: 1 },
  },
  {
    id: 'ember_flick',
    words: ['campfire', 'fireplace', 'fire', 'flame'],
    label: 'Flick a burning ember at {target}',
    labels: { person: 'Flick an ember into {target}\u2019s hair', creature: 'Flick an ember at the {target}\u2019s tail' },
    from: 'near',
    victim: 'any',
    ignite: true,
    player: { gesture: 'point', say: 'Oops. Ember.' },
    item: { effect: 'sparks', anim: 'pulse' },
    react: { tag: 'pain', level: 2, line: 'HOT! HOT! WHY WOULD YOU DO THAT?!' },
    bystanders: { tag: 'fear', level: 1 },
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
    id: 'snake_dangle',
    words: ['snake', 'python', 'cobra'],
    label: 'Dangle the {item} at {target}',
    from: 'held',
    victim: 'person',
    player: { say: 'He just wants a hug!' },
    item: { anim: 'wobble', say: 'Hssssss!' },
    react: { tag: 'fear', level: 3, line: 'NOPE! NOPE! NOPE!' },
  },
  {
    id: 'spider_flick',
    words: ['spider', 'tarantula', 'cockroach'],
    label: 'Flick a {item} at {target}',
    from: 'held',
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
    label: 'Honk the {item} at {target}',
    from: 'held',
    victim: 'person',
    player: { say: '*honk honk*' },
    item: { anim: 'flap', say: 'HONK! HONK! HOOONK!' },
    react: { tag: 'startled', level: 2, line: 'Not the duck! Anything but the duck!' },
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
    shot: { word: 'bubble', from: 'mouth', n: 4, scale: 0.4 },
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
    id: 'dolly_stare',
    words: ['dolly', 'doll', 'puppet'],
    label: 'Waggle the {item} at {target}',
    from: 'held',
    victim: 'person',
    player: { say: '(creepy voice) ...play with me...' },
    item: { anim: 'wave' },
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
    shot: { word: 'dust', from: 'mouth', n: 2, scale: 1.5 },
    hit: 'dust',
    react: { tag: 'disgust', level: 1, line: '*cough* *cough* RUDE!' },
  },
  {
    id: 'watermelon_seeds',
    words: ['watermelon'],
    label: 'Spit seeds at {target}',
    from: 'either',
    victim: 'person',
    player: { gesture: 'nod', say: 'Ptoo! Ptoo! Ptoo!' },
    shot: { word: 'coal', from: 'mouth', n: 3, scale: 0.4 },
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

/* ----- the direct set: done to whoever is looked at, nothing in hand ----- */

/**
 * Crude, rude and a bit edgy, never sexual: every one aimed at a person needs an adult, and the cheekiest (the
 * smack) always ends with the player getting what they deserve. There is deliberately nothing here that touches
 * anyone's chest or anything private, and nothing comes off anyone.
 */
export const DIRECT_MISCHIEF: readonly DirectMischiefDef[] = [
  {
    id: 'butt_smack',
    verb: 'smack_butt',
    on: 'person',
    needs: { adult: true },
    look: 'butt',
    label: 'Smack {their} ass',
    zone: 'hip',
    player: { say: '*SMACK!*' },
    hit: 'sparks',
    yelp: 'EEEK!',
    react: { tag: 'offended', level: 3 },
    retaliate: 'slap',
    bystanders: { tag: 'startled', level: 1 },
  },
  {
    id: 'fart',
    verb: 'fart_at',
    on: 'living',
    needs: { adult: true },
    label: 'Fart at {target}',
    player: { spin: true, say: '*PFFFRRRRRT* \u{1F4A8}', effect: 'dust' },
    shot: { word: 'dust', from: 'hip', n: 2, scale: 2 },
    react: { tag: 'disgust', level: 2, line: "Oh GOD! It's in my MOUTH!" },
    creature: { sound: 'Sniff sniff... BLEH!', level: 2 },
    bystanders: { tag: 'disgust', level: 1 },
  },
  {
    id: 'moon',
    verb: 'moon',
    on: 'living',
    needs: { adult: true },
    label: 'Moon {target}',
    player: { spin: true, gesture: 'bow', censor: true, say: '\u2593\u2593\u2593 CENSORED \u2593\u2593\u2593' },
    react: { tag: 'disgust', level: 3, line: 'MY EYES! It was so PALE!' },
    creature: { sound: '...? ...WOOF! WOOF!', level: 1 },
    bystanders: { tag: 'embarrassed', level: 2 },
  },
  {
    id: 'wedgie',
    verb: 'wedgie',
    on: 'person',
    needs: { adult: true },
    label: 'Give {target} a wedgie',
    zone: 'hip',
    player: { say: '*YOINK!*' },
    yelp: 'YEEOWCH!',
    react: { tag: 'pain', level: 2, line: 'My DIGNITY! You stretched my DIGNITY!' },
    retaliate: 'shove',
  },
  {
    id: 'wet_willy',
    verb: 'wet_willy',
    on: 'person',
    needs: { adult: true },
    label: 'Give {target} a wet willy',
    zone: 'temple',
    player: { lick: true, say: '*slurp* ...*squelch*' },
    yelp: 'GYAAH!',
    react: { tag: 'gross_wet', level: 2, line: 'IN MY EAR?! Why is it WARM?!' },
    retaliate: 'shove',
  },
  {
    id: 'flip_off',
    verb: 'flip_off',
    on: 'person',
    needs: { adult: true },
    label: 'Flip {target} off',
    player: { gesture: 'point', censor: true, say: '\u2593 *rude gesture* \u2593' },
    react: { tag: 'offended', level: 2, line: 'Well I NEVER!' },
  },
  {
    id: 'swear',
    verb: 'swear_at',
    on: 'person',
    needs: { adult: true },
    label: 'Swear at {target}',
    player: { gesture: 'stomp', say: 'You #@$%&! *BLEEP* *BLEEEEP*!' },
    react: { tag: 'offended', level: 2, line: 'Such LANGUAGE! In PUBLIC!' },
  },
  {
    id: 'burp',
    verb: 'burp_at',
    on: 'living',
    needs: { adult: true },
    label: 'Burp in {target}\u2019s face',
    player: { gesture: 'nod', say: '*BUUUUURRRRRP*' },
    shot: { word: 'cotton ball', from: 'mouth', n: 2, scale: 2 },
    hit: 'steam',
    react: { tag: 'disgust', level: 2, line: 'It smells like ONIONS and REGRET!' },
    creature: { sound: 'Sniff... *sneeze*' },
  },
  {
    id: 'noogie',
    verb: 'noogie',
    on: 'person',
    needs: { adult: true },
    label: 'Give {target} a noogie',
    zone: 'head',
    player: { say: '*rub rub rub rub rub*' },
    react: { tag: 'annoyed', level: 2, line: 'My HAIR! That took an HOUR!' },
    retaliate: 'shove',
  },
  {
    id: 'spit',
    verb: 'spit_at',
    on: 'person',
    needs: { adult: true },
    label: 'Spit at {target}\u2019s feet',
    player: { gesture: 'nod', say: '*HAWWWK* ...ptoo!' },
    shot: { word: 'bubble', from: 'mouth', scale: 0.4, at: 'foot' },
    hit: 'drip',
    react: { tag: 'offended', level: 2, line: 'Did you just SPIT at me?! These are NEW shoes!' },
  },
  {
    id: 'fake_sneeze',
    verb: 'fake_sneeze',
    on: 'person',
    needs: { adult: true },
    label: 'Fake-sneeze on {target}',
    player: { gesture: 'gasp', say: 'AH... AH... AAACHOO! ...jk' },
    shot: { word: 'bubble', from: 'mouth', n: 4, scale: 0.35 },
    hit: 'water_spray',
    react: { tag: 'gross_wet', level: 2, line: 'Was that REAL?! I felt it! I FELT IT!' },
  },
  {
    id: 'spitball',
    verb: 'spitball',
    on: 'person',
    needs: { adult: true },
    label: 'Spitball {target}',
    player: { lick: true, gesture: 'point', say: '*fwip*' },
    launch: 'spitball',
    hit: 'drip',
    react: { tag: 'gross_wet', level: 1, line: 'A SPITBALL?! What are we, TWELVE?!' },
  },
  {
    id: 'raspberry',
    verb: 'raspberry',
    on: 'living',
    needs: { adult: true },
    label: 'Blow a raspberry at {target}',
    player: { gesture: 'wave', say: 'PBBBBBTTTHHHHH!' },
    hit: 'drip',
    react: { tag: 'annoyed', level: 1, line: 'Real mature.' },
    creature: { sound: '?!' },
  },
  /* themed to what they are (universal rule 23): the player does it, and what the creature does is the result */
  {
    id: 'baby_spank',
    verb: 'spank',
    on: 'person',
    kinds: ['baby', 'infant', 'newborn'],
    label: 'Spank {target}',
    zone: 'hip',
    player: { say: '*pat pat* Naughty!' },
    react: { tag: 'sad', level: 2, line: 'WAAAAAAAAH!' },
  },
  {
    id: 'tickle',
    verb: 'tickle',
    on: 'person',
    kinds: ['baby', 'infant', 'newborn', 'fairy'],
    label: 'Tickle {target}',
    zone: 'hip',
    player: { say: 'Tickle tickle tickle!' },
    react: { tag: 'delight', level: 2 },
  },
  {
    id: 'baby_raspberry',
    verb: 'raspberry_tummy',
    on: 'person',
    kinds: ['baby', 'infant', 'newborn'],
    label: 'Blow a raspberry on {target}\u2019s tummy',
    zone: 'hip',
    player: { say: 'PBBBBTHHHH!' },
    react: { tag: 'delight', level: 3, line: 'Ah-hahaha! Agaaa!' },
  },
  {
    id: 'baby_dummy',
    verb: 'steal_dummy',
    on: 'person',
    kinds: ['baby', 'infant', 'newborn'],
    label: 'Steal {target}\u2019s dummy',
    zone: 'face',
    takes: 'pacifier',
    player: { say: 'Got your dummy!' },
    react: { tag: 'sad', level: 2, line: 'WAAAAH! Mama!' },
  },
  {
    id: 'boop',
    verb: 'boop',
    on: 'living',
    kinds: ['baby', 'infant', 'newborn', 'dog', 'puppy', 'cat', 'kitten', 'tabby'],
    label: 'Boop {target}\u2019s nose',
    zone: 'face',
    player: { say: 'Boop!' },
    react: { tag: 'startled', level: 1, line: 'Ba?!' },
    creature: { sound: 'Snrk?!', level: 1 },
  },
  {
    id: 'pull_tail',
    verb: 'pull_tail',
    on: 'creature',
    kinds: ['dog', 'puppy', 'cat', 'kitten', 'tabby', 'duck', 'goose'],
    label: 'Pull {target}\u2019s tail',
    zone: 'tail',
    player: { say: '*tug*' },
    react: { tag: 'pain', level: 1 },
    creature: { sound: 'YELP!', level: 2 },
  },
  {
    id: 'belly_rub',
    verb: 'belly_rub',
    on: 'creature',
    kinds: ['dog', 'puppy'],
    label: 'Rub {target}\u2019s belly',
    zone: 'hip',
    player: { say: 'Who\u2019s a good boy?' },
    react: { tag: 'delight', level: 2 },
    creature: { sound: '*happy panting* Arf!' },
  },
  {
    id: 'fake_throw',
    verb: 'fake_throw',
    on: 'creature',
    kinds: ['dog', 'puppy'],
    label: 'Pretend to throw a ball for {target}',
    player: { gesture: 'arms_up', say: 'Fetch! ...Psych!' },
    react: { tag: 'sad', level: 1 },
    creature: { sound: 'Woof?! ...*whine*', level: 2 },
  },
  {
    id: 'cat_wrong_way',
    verb: 'stroke_backwards',
    on: 'creature',
    kinds: ['cat', 'kitten', 'tabby'],
    label: 'Stroke {target} the wrong way',
    zone: 'hip',
    player: { say: '*fluff fluff*' },
    react: { tag: 'annoyed', level: 2 },
    creature: { sound: 'HSSSSS!', level: 2 },
  },
  {
    id: 'fairy_flick',
    verb: 'flick',
    on: 'person',
    kinds: ['fairy'],
    label: 'Flick {target}',
    zone: 'head',
    player: { say: '*flick*' },
    react: { tag: 'pain', level: 1, line: 'Ow! Rude!' },
  },
  {
    id: 'fairy_blow',
    verb: 'blow_away',
    on: 'person',
    kinds: ['fairy'],
    label: 'Blow {target} away',
    player: { gesture: 'gasp', say: '*FWOOOOOSH*' },
    shot: { word: 'dust', from: 'mouth', n: 2, scale: 1.2 },
    react: { tag: 'startled', level: 3, line: 'Wheeeee-AAAAH!' },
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
const awake = (engine: Engine, e: Entity) => flags(engine, e).includes('alive') && e.state.knocked_out !== true && e.state.asleep !== true && e.state.dead !== true;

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
  return list[hashOf(key) % list.length];
}

const fill = (s: string, target: string, item: string) => s.replace(/\{target\}/g, target).replace(/\{item\}/g, item);

/** Whether the library's verb binds on these roles. */
const binds = (engine: Engine, verb: string, roles: Record<string, string>): boolean => {
  const p = engine.programs.choose(engine, verb, roles);
  return !!p && Object.keys(p.roles).every((r) => r in roles);
};

/** Away from `who` (the player, or whoever did it), on wings or on foot: `far` runs off and turns to glare back
 *  (the command's touch keeps idle life off them for a while, so they keep away), `near` jumps back. The player is
 *  named directly (the library's `avoid` and `recoil` take any entity as `target`; the player is no entity unless a
 *  body stands in for them). */
function away(engine: Engine, v: Entity, dist: 'far' | 'near', who = 'player'): Step2[] {
  const wings = familyHas(v, 'wing');
  const feet = !!anchorSetOf(v)?.set.list.some((a) => a.type === 'foot');
  if (!wings && !feet) return [{ op: 'anim', id: v.id, name: 'shake', times: 2 }];
  const style = wings ? 'fly' : dist === 'far' ? 'walk' : 'hop';
  const out: Step2[] = [{ op: 'move', id: v.id, to: { rel: 'away', of: who, dist }, speed: 'run', style }];
  if (dist === 'far') out.push({ op: 'set', id: v.id, face: who, expression: 'angry' });
  return out;
}

function familyHas(e: Entity, kind: string): boolean {
  const fig = figureOfEntity(e);
  return !!fig && [...partKinds(fig).values()].some((k) => k.kind === kind);
}

/** Extras for a reaction: an animal's own noise and level, the person getting the doer back first, and who did it
 *  (the player unless a typed command had someone else do it). */
export interface ReactOpts {
  creature?: { sound: string; level?: Level };
  retaliate?: (typeof RETALIATE)[number];
  who?: string;
  /** What was done (the entry's id): the victim remembers it (mind/memory.ts), and a repeat by the same one
   *  escalates. None for one who only saw it. */
  act?: string;
  /** What it was done with. */
  item?: string;
}

/** A pal's prank, laughed off. */
const LAUGH_OFF = ['Ha! Good one.', 'Oh, you!', 'Hah! Classic.', 'You got me!'];

/** The reserved keys a reaction's first beat carries: what the victim remembers (tasks.ts hands them to memory). */
function feltState(act: string, who: string, tag: ReactionTag, level: number, item?: string, extra: Record<string, string | number | boolean> = {}): Record<string, string | number | boolean> {
  return { felt: act, felt_by: who, felt_tag: tag, felt_lv: level, ...(item ? { felt_with: item } : {}), ...extra };
}

/** The victim marches up to `who` and slaps them (or shoves them), saying `text`; they yell. The player is named
 *  directly, as in `away`; the library's `slap_back` is the same for any entity. */
function retaliation(v: Entity, how: (typeof RETALIATE)[number], text: string, who = 'player', hard = false): Step2[] {
  const hit: Step2 =
    how === 'slap'
      ? { op: 'reach', id: v.id, limb: 'handR', to: `${who}@head`, alt: [who], dur: 0.18, hold: 0.25 }
      : { op: 'reach', id: v.id, limb: 'hands', to: who, dur: 0.25, hold: 0.3 };
  // fed up (a third time): the other hand too, and a stomp
  const again: Step2[] = hard
    ? [
        { op: 'reach', id: v.id, limb: how === 'slap' ? 'handR' : 'hands', back: true, dur: 0.15 },
        { op: 'par', do: [how === 'slap' ? { op: 'reach', id: v.id, limb: 'handL', to: `${who}@head`, alt: [who], dur: 0.18, hold: 0.25 } : { op: 'reach', id: v.id, limb: 'hands', to: who, dur: 0.2, hold: 0.3 }, { op: 'say', id: who, text: 'OW! OW!', dur: 1.2 }, { op: 'anim', id: who, name: 'wobble' }] },
        { op: 'reach', id: v.id, limb: 'handL', back: true, dur: 0.2 },
        { op: 'anim', id: v.id, name: 'stomp' },
      ]
    : [];
  // they remember getting the doer back; another alive remembers being hit
  const did = { felt: how === 'slap' ? 'slapped_back' : 'shoved_back', felt_by: who, felt_did: true };
  return [
    { op: 'set', id: v.id, face: who, expression: 'angry', state: did },
    ...(who !== 'player' && who !== PLAYER_BODY ? [{ op: 'set' as const, id: who, state: { felt: how === 'slap' ? 'slapped' : 'shoved', felt_by: v.id } }] : []),
    { op: 'move', id: v.id, to: { rel: 'near', of: who, dist: 'close' }, speed: 'run', style: 'walk' },
    {
      op: 'par',
      do: [
        hit,
        { op: 'say', id: v.id, text, dur: 2.6 },
        { op: 'say', id: who, text: how === 'slap' ? 'OW!' : 'WHOA!', dur: 1.4, delay: 0.2 },
        { op: 'anim', id: who, name: how === 'slap' ? 'shake' : 'wobble', delay: 0.2 },
        { op: 'effect', name: 'sparks', id: who, dur: 0.8, delay: 0.2 },
      ],
    },
    ...again,
    { op: 'reach', id: v.id, limb: how === 'slap' ? 'handR' : 'hands', back: true, dur: 0.3 },
  ];
}

/** How the victim takes it, by class, tag and level; `key` picks the line; `line` overrides it; a person turns to
 *  `faceTo` first (the doer, or for a bystander the victim). */
export function reactionSteps(engine: Engine, v: Entity, tag: ReactionTag, level: Level, key: string, line?: string, delay = 0, faceTo = 'player', opts: ReactOpts = {}): Step2[] {
  const cls = classOf(engine, v);
  const at = delay ? { delay } : {};
  const who = opts.who ?? 'player';
  // what it remembers of who did it (mind/memory.ts): a repeat escalates (the second time "AGAIN?!" and harder, the
  // third they get them back hard and storm off), and a pal's mild prank is laughed off
  const act = opts.act;
  // (what they enjoy is never held against anyone: it does not escalate)
  const glad = tag === 'delight';
  const prior = act && !glad ? engine.memory.times(v.id, who, act) : 0;
  const pal = !!act && !glad && prior === 0 && level <= 2 && !opts.retaliate && engine.memory.feelingAbout(v.id, who).fond;
  if (prior >= 1) level = Math.min(3, level + 1) as Level;
  const retaliate = opts.retaliate ?? (prior >= 2 && cls === 'person' ? 'shove' : undefined);
  const felt = act ? { state: feltState(act, who, tag, level, opts.item, pal ? { felt_fond: true } : {}) } : {};
  if (cls === 'person' && pal) {
    return [
      { op: 'set', id: v.id, face: faceTo, expression: 'happy', ...felt, ...at },
      { op: 'par', do: [{ op: 'say', id: v.id, text: pickOf(LAUGH_OFF, `${key}|${v.id}|pal`), dur: 2, ...at }, { op: 'anim', id: v.id, name: 'laugh', ...at }] },
    ];
  }
  if (cls === 'person') {
    const r = PERSON_REACT[tag];
    const beat = r.beats[level - 1];
    const said = line ?? pickOf(r.lines[level - 1], `${key}|${v.id}|${tag}`);
    const text = prior >= 2 ? `THAT'S IT! ${said}` : said;
    const out: Step2[] = [{ op: 'set', id: v.id, face: faceTo, expression: beat.face, ...felt, ...at }];
    if (prior === 1) out.push({ op: 'par', do: [{ op: 'say', id: v.id, text: 'AGAIN?!', dur: 1.3, ...at }, { op: 'anim', id: v.id, name: 'stomp', ...at }] });
    // getting the doer back: the look and the gesture, then up to them with the line
    if (retaliate) {
      if (beat.anim) out.push({ op: 'anim', id: v.id, name: beat.anim, ...at });
      out.push(...retaliation(v, retaliate, text, who, prior >= 2));
    } else {
      const now: Step2[] = [{ op: 'say', id: v.id, text, dur: 2.4, ...at }];
      if (beat.anim) now.push({ op: 'anim', id: v.id, name: beat.anim, ...at });
      if (beat.fx) now.push({ op: 'effect', name: beat.fx, id: v.id, dur: 2, ...at });
      out.push({ op: 'par', do: now });
      // something wet on the face: a hand wipes it off
      if (beat.wipe) out.push({ op: 'reach', id: v.id, limb: 'handR', to: `${v.id}.face`, alt: [`${v.id}@head`], dur: 0.25, hold: 0.5 }, { op: 'reach', id: v.id, limb: 'handR', back: true, dur: 0.25 });
      if (beat.verb) {
        if (binds(engine, beat.verb, { self: v.id })) out.push({ op: 'call', verb: beat.verb, roles: { self: v.id } });
        // hands up and backing off a step
        if (beat.verb === 'hands_up') out.push({ op: 'move', id: v.id, to: { rel: 'away', of: who, dist: 'close' }, speed: 'slow', style: 'walk' });
      }
      if (beat.ko) out.push({ op: 'set', id: v.id, state: { knocked_out: true }, dur: 0.6 });
    }
    // one who got the doer back always storms off after
    if (beat.flee || retaliate) out.push(...away(engine, v, 'far', who));
    return out;
  }
  if (cls === 'creature') {
    const r = CREATURE_REACT[tag];
    const lv = Math.min(3, (opts.creature?.level ?? level) + (prior >= 1 && opts.creature?.level ? 1 : 0));
    const sound = opts.creature?.sound ?? r.sound;
    const now: Step2[] = [{ op: 'set', id: v.id, expression: r.face, ...felt }, { op: 'say', id: v.id, text: prior >= 1 ? `${sound} ${sound}` : sound, dur: 1.8 }, { op: 'anim', id: v.id, name: glad ? 'bounce' : 'shake' }];
    if (glad) now.push({ op: 'effect', name: 'hearts', id: v.id, dur: 1.6 });
    const out: Step2[] = [{ op: 'par', do: now }];
    if (delay) out.unshift({ op: 'wait', dur: delay });
    // a happy one stays for more
    if (glad) return out;
    if (tag === 'pain' && lv === 3) out.push({ op: 'set', id: v.id, state: { knocked_out: true }, dur: 0.6 });
    else if (lv >= 2) out.push(...away(engine, v, lv === 3 ? 'far' : 'near', who));
    return out;
  }
  // a thing: it wobbles, and at full strength falls over
  return [{ op: 'anim', id: v.id, name: level === 3 ? 'fall_over' : 'wobble', ...at }];
}

/** People near the victim who see it happen (not the victim, the item or whoever did it), nearest first, at most
 *  two. */
export function bystanders(engine: Engine, v: Entity, not: readonly string[]): Entity[] {
  const w = engine.world;
  const at = w.worldPos(v);
  return w
    .list()
    .filter((e) => e.id !== v.id && !not.includes(e.id) && classOf(engine, e) === 'person')
    .map((e) => ({ e, d: Math.hypot(w.worldPos(e)[0] - at[0], w.worldPos(e)[2] - at[2]) }))
    .filter((x) => x.d <= 5)
    .sort((a, b) => a.d - b.d || (a.e.id < b.e.id ? -1 : 1))
    .slice(0, 2)
    .map((x) => x.e);
}

/* ----- what flies: bits from the mouth or the item, an ember ----- */

/** The bits a hit flies over in when an entry says none: water as blobs, dust and smoke as grey fluff, steam as
 *  white puffs, snow as a snowball, fire as a little fireball. */
const SHOT_BY_HIT: Partial<Record<Effect, Omit<Shot, 'from'>>> = {
  drip: { word: 'bubble', n: 2, scale: 0.4 },
  water_spray: { word: 'bubble', n: 4, scale: 0.45 },
  dust: { word: 'dust', n: 2, scale: 1.5 },
  smoke: { word: 'dust', n: 2, scale: 2 },
  steam: { word: 'cotton ball', n: 2, scale: 2 },
  snow: { word: 'snowball', n: 2, scale: 0.8 },
  fire: { word: 'fireball', scale: 0.3 },
};

/** The bits an entry flies at its victim: its own, else from its hit (from the item when there is one, else the
 *  mouth); none with a launch, or for a hit done by hand (a smack lands where the hand does). */
export function shotFor(d: { shot?: Shot; hit?: Effect; launch?: string; zone?: string }, hasItem: boolean): Shot | null {
  if (d.shot) return d.shot;
  if (d.launch || d.zone || !d.hit) return null;
  const by = SHOT_BY_HIT[d.hit];
  return by ? { ...by, from: hasItem ? 'item' : 'mouth' } : null;
}

/** A volley: `n` bits spawned at `from`, flying one after another in arcs to `to`, popping as they land. */
function volley(word: string, from: { anchor: string; alt: string[] }, to: { anchor: string; alt: string[] }, n = 1, scale = 1): Step2[] {
  const refs = Array.from({ length: n }, (_, k) => `mischief_bit${k}`);
  const gap = (k: number) => (k ? { delay: Math.round(0.15 * k * 100) / 100 } : {});
  return [
    { op: 'par', do: refs.map((ref): Step2 => ({ op: 'spawn', ref, word, at: { anchor: from.anchor, alt: from.alt }, scale })) },
    { op: 'par', do: refs.map((ref, k): Step2 => ({ op: 'move', id: ref, to: { anchor: to.anchor, alt: to.alt }, style: 'arc', speed: 'run', ...gap(k) })) },
    { op: 'par', do: refs.map((ref): Step2 => ({ op: 'remove', id: ref, how: 'pop' })) },
  ];
}

/** Where on `v` things fly to: the head (else its top, else itself), or the feet. */
const aimAt = (v: Entity, where: 'head' | 'foot' = 'head') => (where === 'foot' ? { anchor: `${v.id}@foot`, alt: [`${v.id}@base`, v.id] } : { anchor: `${v.id}@head`, alt: [`${v.id}@top`, v.id] });

/** Where a shot starts: the doer's mouth or hip, or the item's top. */
function shotFrom(s: Shot, who: string, item?: Entity): { anchor: string; alt: string[] } {
  if (s.from === 'item' && item) return { anchor: `${item.id}@top`, alt: [item.id] };
  if (s.from === 'hip') return { anchor: `${who}@hip`, alt: [who] };
  return { anchor: `${who}@mouth`, alt: [`${who}@head`, who] };
}

/** The moment something lands on someone alive: they flinch (a thing wobbles), with the hit's effect on them. */
function landing(engine: Engine, v: Entity, hit: Effect | undefined): Step2 {
  const living = classOf(engine, v) !== 'thing';
  const out: Step2[] = [{ op: 'anim', id: v.id, name: living ? 'shake' : 'wobble' }];
  if (hit) out.push({ op: 'effect', name: hit, id: v.id, dur: 1.2 });
  return out.length === 1 ? out[0] : { op: 'par', do: out };
}

/* ----- fire ----- */

/** Whether a prank throws water out of a liquid container (a bucket sloshed, a drink splashed). */
function sloshes(engine: Engine, d: MischiefDef, item: Entity): boolean {
  return (d.hit === 'water_spray' || d.item?.effect === 'water_spray') && isLiquidContainer(engine, item);
}

/** Whether a thing can be set alight: something that burns (or a building) and is not burning or burnt out
 *  already; a person or an animal always (their hair, their tail). */
function canBurn(engine: Engine, v: Entity): boolean {
  if (v.state.on_fire === true || v.state.burnt_out === true || v.state.burnt === true) return false;
  const c = classOf(engine, v);
  if (c === 'person' || c === 'creature') return true;
  return c === 'thing' && (!!v.structure || flags(engine, v).includes('flammable'));
}

/**
 * `v` set alight for real (the kernel's fire, sim/kernel.ts): `on_fire` draws the flames and smoke, heats what is
 * near and spreads to what burns. A person yelps, runs a few steps, pats their hair out (the fire goes out with a
 * hiss of steam) and turns on `who` with `line`; an animal yelps, bolts, rolls and shakes it out; a thing just
 * burns, and the people near it react (and step back from the heat by themselves).
 */
function burnSteps(engine: Engine, v: Entity, line: string, who: string, cr?: string, act?: string, item?: string): Step2[] {
  const c = classOf(engine, v);
  // the living remember who set them alight (mind/memory.ts); a second time, they say so
  const lit: Step2 = { op: 'set', id: v.id, state: { on_fire: true, ...(act && c !== 'thing' ? { felt: act, felt_by: who, felt_lv: 3, ...(item ? { felt_with: item } : {}) } : {}) } };
  if (act && c === 'person' && engine.memory.times(v.id, who, act) >= 1) line = `AGAIN?! ${line}`;
  if (c === 'person') {
    return [
      lit,
      { op: 'par', do: [{ op: 'set', id: v.id, face: who, expression: 'scared' }, { op: 'say', id: v.id, text: 'MY HAIR! MY HAIR IS ON FIRE!', dur: 1.8 }, { op: 'anim', id: v.id, name: 'jump' }] },
      { op: 'par', do: [{ op: 'move', id: v.id, to: { rel: 'away', of: who, dist: 'near' }, speed: 'run', style: 'walk' }, { op: 'say', id: v.id, text: 'HOT HOT HOT HOT!', dur: 1.4, delay: 0.3 }] },
      { op: 'par', do: [{ op: 'reach', id: v.id, limb: 'handR', to: `${v.id}@head`, dur: 0.18, hold: 0.1 }, { op: 'say', id: v.id, text: '*pat pat pat pat*', dur: 1.4 }] },
      // patting it out, one hand and the other
      { op: 'reach', id: v.id, limb: 'handL', to: `${v.id}@head`, dur: 0.18, hold: 0.1 },
      { op: 'reach', id: v.id, limb: 'handR', back: true, dur: 0.15 },
      { op: 'reach', id: v.id, limb: 'handR', to: `${v.id}@head`, dur: 0.18, hold: 0.1 },
      { op: 'par', do: [{ op: 'set', id: v.id, state: { on_fire: false } }, { op: 'effect', name: 'steam', id: v.id, dur: 1.5 }, { op: 'reach', id: v.id, limb: 'hands', back: true, dur: 0.3 }] },
      { op: 'par', do: [{ op: 'set', id: v.id, face: who, expression: 'angry' }, { op: 'say', id: v.id, text: line, dur: 2.4 }, { op: 'anim', id: v.id, name: 'stomp' }] },
      ...away(engine, v, 'far', who),
    ];
  }
  if (c === 'creature') {
    return [
      lit,
      { op: 'par', do: [{ op: 'set', id: v.id, expression: 'scared' }, { op: 'say', id: v.id, text: cr ?? 'YELP! YELP!', dur: 1.6 }, { op: 'anim', id: v.id, name: 'shake', times: 2 }] },
      ...away(engine, v, 'near', who),
      { op: 'par', do: [{ op: 'anim', id: v.id, name: 'spin', times: 2 }, { op: 'set', id: v.id, state: { on_fire: false } }, { op: 'effect', name: 'steam', id: v.id, dur: 1.5 }] },
      { op: 'set', id: v.id, face: who, expression: 'angry' },
    ];
  }
  // a thing catches: the world burns it from here
  return [{ op: 'par', do: [lit, { op: 'anim', id: v.id, name: 'wobble' }] }];
}

/* ----- an item's mischief ----- */

/** The steps of one mischief: `item` the thing used, `v` the victim. The player never moves: their part is a gesture
 *  and a line where they stand, an arm thrust at the victim with what they hold (so it moves too), bits that fly,
 *  and the victim's own reaction. */
export function mischiefSteps(engine: Engine, def: MischiefDef, item: Entity, v: Entity): Step2[] {
  const tName = nameOf(v);
  const iName = nameOf(item);
  const i = item.id;
  const held = engine.world.player.held === i;
  const shot = def.ignite ? null : shotFor(def, true);
  const out: Step2[] = [];
  // with a shot from the mouth, what is held goes to it first (a bite of watermelon, a swig)
  if (held && shot?.from === 'mouth') out.push({ op: 'reach', id: 'player', limb: 'handR', to: 'player@mouth', alt: ['player@head'], dur: 0.3, hold: 0.3 });
  // the player's part and the item's, together
  const go: Step2[] = [];
  // held: the arm thrusts it at them (the item moves with the hand); else the player points, or does their gesture
  if (held && shot?.from !== 'mouth') go.push({ op: 'reach', id: 'player', limb: 'handR', to: aimAt(v).anchor, alt: aimAt(v).alt, dur: 0.35, hold: 0.6 });
  if (def.player?.gesture) go.push({ op: 'anim', id: 'player', name: def.player.gesture });
  else if (!held) go.push({ op: 'anim', id: 'player', name: 'point' });
  if (def.player?.say) go.push({ op: 'say', id: 'player', text: fill(def.player.say, tName, iName), dur: 2.4 });
  const it = def.item;
  // an item lying near does its bit with a move of its own (unless it opens or lights: that is its move)
  const itemAnim = it?.anim ?? (!held && !it?.open && !it?.light && !item.structure ? 'wobble' : undefined);
  if (itemAnim) go.push({ op: 'anim', id: i, name: itemAnim });
  if (it?.effect) go.push({ op: 'effect', name: it.effect, id: i, dur: 1.4 });
  if (it?.say) go.push({ op: 'say', id: i, text: fill(it.say, tName, iName), dur: 2.2 });
  if (it?.open) out.push({ op: 'if', cond: { has: i, anchor: 'hinge' }, then: [{ op: 'pick', as: 'lid', from: `${i}@hinge`, by: 'primary' }, { op: 'operate', id: i, part: 'lid', to: 'open', dur: 0.5 }] });
  if (it?.light) go.push({ op: 'each', in: `${i}@light`, as: 'lamp', do: [{ op: 'operate', id: i, part: 'lamp', to: it.light }] });
  // a candle or a lantern lit for real (its flame is the kernel's), before it sets anything alight
  if (def.ignite && containedFlame(engine.props(item) as Props | null) && item.state.on_fire !== true) go.push({ op: 'set', id: i, state: { on_fire: true } });
  if (go.length) out.push({ op: 'par', do: go });
  if (held && (shot?.from === 'mouth' || go.some((s) => s.op === 'reach'))) out.push({ op: 'reach', id: 'player', limb: 'handR', back: true, dur: 0.25 });
  // the victim turns to see; something flies at them; it lands
  if (def.launch) {
    out.push(
      { op: 'spawn', ref: 'mischief_shot', word: def.launch, at: { anchor: `${i}@top` }, scale: 0.8 },
      { op: 'move', id: 'mischief_shot', to: aimAt(v), style: 'arc', speed: 'run' },
      { op: 'remove', id: 'mischief_shot', how: 'pop' },
    );
  }
  if (shot) out.push(...volley(shot.word, shotFrom(shot, 'player', item), aimAt(v, shot.at), shot.n, shot.scale));
  const key = def.id;
  const line = def.react.line ? fill(def.react.line, tName, iName) : undefined;
  if (def.ignite) {
    // an ember flies from the flame and the victim catches
    out.push(...volley('fireball', { anchor: `${i}@light`, alt: [`${i}@top`, i] }, aimAt(v), 1, 0.3));
    out.push(...burnSteps(engine, v, line ?? 'You MANIAC!', 'player', undefined, def.id, item.id));
    const seen = def.bystanders ? bystanders(engine, v, [i]) : [];
    if (seen.length && def.bystanders) out.push({ op: 'par', do: seen.map((e, n): Step2 => ({ op: 'par', do: reactionSteps(engine, e, def.bystanders!.tag, def.bystanders!.level, key, 'FIRE! FIRE!', 0.3 * n, v.id).filter((s) => s.op !== 'call') })) });
    out.push({ op: 'par', do: [{ op: 'anim', id: 'player', name: 'laugh' }, { op: 'say', id: 'player', text: 'Hehehe.', dur: 1.4 }] });
    return out;
  }
  if (def.launch || shot || def.hit) out.push(landing(engine, v, def.hit));
  // the reaction, and those who saw it
  const mine = reactionSteps(engine, v, def.react.tag, def.react.level, key, line, 0, 'player', { act: def.id, item: item.id });
  const seen = def.bystanders ? bystanders(engine, v, [i]) : [];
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

/* ----- who it can be done to: adults, and what to call them ----- */

/** Words that say young (or may: a student, a twin): such a person is never an adult here. Tokens of the word and
 *  label, plus any word with "boy", "girl" or "kid" in it but a cowboy's or a cowgirl's. */
const YOUNG = new Set(['baby', 'babies', 'infant', 'toddler', 'newborn', 'kid', 'kids', 'kiddo', 'child', 'children', 'teen', 'teens', 'teenager', 'tween', 'youth', 'young', 'junior', 'minor', 'student', 'pupil', 'orphan', 'son', 'daughter', 'twin', 'twins', 'bully', 'little', 'tot', 'cub', 'scout', 'page', 'squire', 'cupid', 'fairy', 'elf', 'gnome', 'doll', 'dolly', 'puppet']);
const YOUNG_IN = /boy|girl|kid|baby|child/;
const GROWN_UPS = new Set(['cowboy', 'cowgirl', 'cowboys', 'cowgirls']);
/** A drawn person at least this tall (as drawn, before any scaling) can be grown up; a child figure is about 1.5 m. */
export const ADULT_MIN_M = 1.6;

const tokensOf = (e: Entity): string[] => `${e.word} ${e.label}`.toLowerCase().split(/[^a-z]+/).filter(Boolean);

/**
 * Whether a person is a grown-up, conservatively (unknown is not): a code-drawn person (a biped figure, a human or
 * humanoid), drawn at least ADULT_MIN_M tall, whose word and label say nothing young. The figure's own height,
 * never the entity's scale: a girl made big is still a girl.
 */
export function isAdult(engine: Engine, e: Entity): boolean {
  if (!PEOPLE.has(e.kind) || !flags(engine, e).includes('alive')) return false;
  const fig = figureOfEntity(e);
  if (!fig || fig.rig !== 'biped' || !(fig.heightM >= ADULT_MIN_M)) return false;
  for (const t of tokensOf(e)) {
    if (YOUNG.has(t)) return false;
    if (YOUNG_IN.test(t) && !GROWN_UPS.has(t)) return false;
  }
  return true;
}

const SHE = new Set(['woman', 'women', 'lady', 'ladies', 'mother', 'mom', 'mum', 'mama', 'grandmother', 'grandma', 'granny', 'queen', 'princess', 'duchess', 'countess', 'empress', 'bride', 'wife', 'sister', 'aunt', 'nun', 'witch', 'actress', 'waitress', 'stewardess', 'hostess', 'heiress', 'goddess', 'priestess', 'ballerina', 'mermaid', 'maid', 'nanny', 'cowgirl', 'madam', 'diva', 'she', 'her']);
const HE = new Set(['man', 'men', 'gentleman', 'guy', 'father', 'dad', 'grandfather', 'grandpa', 'king', 'prince', 'duke', 'count', 'emperor', 'groom', 'husband', 'brother', 'uncle', 'monk', 'priest', 'pope', 'wizard', 'actor', 'waiter', 'butler', 'sir', 'lord', 'mister', 'cowboy', 'santa', 'he', 'him']);
const NOT_MAN = new Set(['human', 'humanoid', 'shaman', 'talisman', 'caiman', 'ottoman', 'german', 'superhuman']);

/** "her", "his" or "their", from a person's word and label ("policewoman" her, "fisherman" his); unknown or both is
 *  "their". */
export function pronounOf(e: Entity): 'her' | 'his' | 'their' {
  let she = false;
  let he = false;
  for (const t of tokensOf(e)) {
    if (SHE.has(t) || t.endsWith('woman') || t.endsWith('women')) she = true;
    else if (HE.has(t) || ((t.endsWith('man') || t.endsWith('men')) && !NOT_MAN.has(t))) he = true;
  }
  return she === he ? 'their' : she ? 'her' : 'his';
}

/** Whether `v` is one of the kinds a themed entry is for (its word or label says so: "baby", "tabby"). */
export function isKindOf(v: Entity, kinds: readonly string[]): boolean {
  const words = `${v.word} ${v.label}`.toLowerCase();
  const tokens = tokensOf(v);
  return kinds.some((k) => (k.includes(' ') ? words.includes(k) : tokens.includes(k)));
}

/** Whether a direct entry can be done to `v`: its class fits, a themed one is for its kind, and anything else done
 *  to a person needs an adult. */
function directFits(engine: Engine, d: DirectMischiefDef, v: Entity): boolean {
  const c = classOf(engine, v);
  if (!c || c === 'thing' || !fits(d.on, c)) return false;
  if (d.kinds) return isKindOf(v, d.kinds);
  return c !== 'person' || isAdult(engine, v);
}

/** The steps of a direct mischief on `v`, done by `who` (the player, from where they stand; or someone a typed
 *  command names, who walks up first): their part, what flies or lands, the victim's yelp, their reaction (getting
 *  the doer back, where the entry says), and those who saw. */
export function directSteps(engine: Engine, d: DirectMischiefDef, v: Entity, who = 'player'): Step2[] {
  const out: Step2[] = [];
  const p = d.player;
  const t = (s: string) => fillDirect(s, v);
  // someone else doing it walks up to them first (the player, or the body standing in for them, does it from where
  // they stand)
  if (who !== 'player' && who !== PLAYER_BODY) out.push({ op: 'move', id: who, to: { rel: 'near', of: v.id, dist: 'close' }, speed: 'walk', style: 'walk', face: v.id });
  // turning their back first (the moon, the fart), and licking a finger (the wet willy)
  if (p.spin) out.push({ op: 'anim', id: who, name: 'spin' });
  if (p.lick) out.push({ op: 'reach', id: who, limb: 'handR', to: `${who}@mouth`, alt: [`${who}@head`], dur: 0.3, hold: 0.3 });
  const go: Step2[] = [];
  if (d.zone) {
    const at = d.zone === 'temple' ? `${v.id}.templeL` : d.zone === 'tail' ? `${v.id}%tail` : `${v.id}@${d.zone}`;
    // (someone else who walked up bends down to a small one: a baby, a dog; the player does it from where they stand)
    const lean = who !== 'player' && who !== PLAYER_BODY ? { lean: true } : {};
    go.push({ op: 'reach', id: who, limb: 'handR', to: at, alt: d.zone === 'tail' ? [`${v.id}@hip`, v.id] : [`${v.id}@head`, v.id], dur: 0.22, hold: 0.25, ...lean });
  }
  // what is taken comes out of their mouth into the hand as it comes back (a baby's dummy)
  if (d.takes) go.push({ op: 'spawn', ref: 'mischief_take', word: d.takes, at: { anchor: `${v.id}@mouth`, alt: [`${v.id}@head`, v.id] }, delay: 0.2 });
  if (p.gesture) go.push({ op: 'anim', id: who, name: p.gesture });
  if (p.say) go.push({ op: 'say', id: who, text: t(p.say), dur: 2.2 });
  if (p.censor) go.push({ op: 'effect', name: 'sparkle', id: who, dur: 1.8 });
  if (p.effect) go.push({ op: 'effect', name: p.effect, id: who, dur: 1.8 });
  if (go.length) out.push({ op: 'par', do: go });
  const back: Step2 | null = d.zone || p.lick ? { op: 'reach', id: who, limb: 'handR', back: true, dur: 0.25 } : null;
  const person = classOf(engine, v) === 'person';
  const yelps = !!d.yelp && person;
  // (a yelp comes the moment the hand lands, the hand coming back as they jump)
  if (back && !yelps) out.push(back);
  if (d.takes) out.push({ op: 'move', id: 'mischief_take', to: { anchor: `${who}@hand:r`, alt: [`${who}@head`, who] }, speed: 'run' }, { op: 'remove', id: 'mischief_take', how: 'fade' });
  if (d.launch) {
    out.push(
      { op: 'spawn', ref: 'mischief_shot', word: d.launch, at: { anchor: `${who}@hand:r`, alt: [`${who}@head`] } },
      { op: 'move', id: 'mischief_shot', to: aimAt(v), style: 'arc', speed: 'run' },
      { op: 'remove', id: 'mischief_shot', how: 'pop' },
    );
  }
  const shot = shotFor(d, false);
  if (shot) out.push(...volley(shot.word, shotFrom(shot, who), aimAt(v, shot.at), shot.n, shot.scale));
  // what lands: they flinch (a smack's yelp below is its own flinch)
  if ((d.launch || shot || d.hit) && !yelps) out.push(landing(engine, v, d.hit));
  // the yelp: they jump, then whirl round
  if (yelps) {
    const now: Step2[] = [{ op: 'set', id: v.id, expression: 'surprised' }, { op: 'say', id: v.id, text: d.yelp!, dur: 1.2 }, { op: 'anim', id: v.id, name: 'jump' }];
    if (d.hit) now.push({ op: 'effect', name: d.hit, id: v.id, dur: 1 });
    if (back) now.push(back);
    out.push({ op: 'par', do: now });
    out.push({ op: 'anim', id: v.id, name: 'whirl' });
  }
  const mine = reactionSteps(engine, v, d.react.tag, d.react.level, d.id, d.react.line ? t(d.react.line) : undefined, 0, who, { creature: d.creature, retaliate: d.retaliate, who, act: d.id });
  const seen = d.bystanders ? bystanders(engine, v, [who]) : [];
  if (seen.length && d.bystanders) {
    const b = d.bystanders;
    const theirs = seen.map((e, n): Step2 => ({ op: 'par', do: reactionSteps(engine, e, b.tag, b.level, d.id, undefined, 0.3 + 0.4 * n, v.id).filter((s) => s.op !== 'call' && s.op !== 'move') }));
    out.push({ op: 'par', do: [mine[0], ...theirs] }, ...mine.slice(1));
  } else out.push(...mine);
  return out;
}

/** Who a sweep tries a direct entry on: the kinds it is themed to, else an adult or a dog as its `on` says. */
export function victimWords(d: DirectMischiefDef): string[] {
  if (d.kinds) return [...d.kinds];
  return d.on === 'creature' ? ['dog'] : d.on === 'living' ? ['woman', 'dog'] : ['woman', 'man'];
}

const fillDirect = (s: string, v: Entity) => s.replace(/\{target\}/g, nameOf(v)).replace(/\{their\}/g, pronounOf(v));

/* ----- the pranks as verbs: a typed command calls them (verbs-react.ts) ----- */

/** The direct entry a prank verb plays ("smack_butt"), if it is one. */
export const prankOf = (verb: string): DirectMischiefDef | undefined => DIRECT_MISCHIEF.find((d) => d.verb === verb);

/**
 * What a prank verb does when a command calls it (`call smack_butt {self, target}`, engine/subscript.ts): exactly
 * the button's steps, done by `self` to `target` (someone a command names walks up first). Done to someone it
 * cannot be (a child, or an animal for one meant for a person), the doer thinks better of it. Null for any other
 * verb.
 */
export function prankSteps(engine: Engine, verb: string, roles: Readonly<Record<string, string>>): Step2[] | null {
  const d = prankOf(verb);
  if (!d) return null;
  const who = roles.self ?? 'player';
  const v = roles.target ? engine.world.get(roles.target) : undefined;
  if (!v) return [{ op: 'anim', id: who, name: 'shrug' }];
  if (!directFits(engine, d, v)) {
    const kid = classOf(engine, v) === 'person' && !isAdult(engine, v);
    return [{ op: 'par', do: [{ op: 'anim', id: who, name: 'shake_head' }, { op: 'say', id: who, text: kid ? 'Nah. Not to a kid.' : 'Nah, not that one.', dur: 1.8 }] }];
  }
  return directSteps(engine, d, v, who);
}

/* ----- who does it: always the player (universal rule 23) ----- */

/** Whether an item entry is the player's own doing with this item: anything alive (a dog, a baby, a goose) is never
 *  told to do it, only used held, the player moving it (a goose squeezed, a snake dangled). */
export function playerDoes(engine: Engine, d: MischiefDef, item: Entity): boolean {
  return !flags(engine, item).includes('alive') || d.from === 'held';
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

/** The state key counting the mischief done to someone looked at: the next press picks the next one. */
export const PRANKED = 'pranked';
const pranksOn = (e: Entity): number => {
  const n = e.state[PRANKED];
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};

/** FNV-1a over a key. */
function hashOf(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** A direct entry done to `v`, as a button. */
function directMischief(engine: Engine, d: DirectMischiefDef, v: Entity): Mischief {
  const label = fillDirect(d.label, v);
  return { label, text: `i ${label.charAt(0).toLowerCase()}${label.slice(1)}`, steps: directSteps(engine, d, v), score: 0.6 + 0.05 * d.react.level, id: d.id, victim: v.id };
}

/* ----- where on someone the player looks ----- */

/** A part of someone the player can look at that is its own target for the button: their behind. */
export type LookZone = 'butt';

/** A body point's place in the world (`v@hip`), or null when it has none. */
function bodyPoint(engine: Engine, v: Entity, type: string): Vec3 | null {
  const r = resolveRef(engine, null, `${v.id}@${type}`, 'place');
  if (!r.ok || !r.targets[0]) return null;
  return pointOf(engine, r.targets[0])?.at ?? null;
}

/**
 * The zone of a person a looked-at point (the crosshair's hit on them, in world coords) is in: `butt` when it is on
 * their back side (behind the line through their hips, the way their chest faces), from a little below the hip
 * point to a little above it (below the waist, above the thighs); else null. Null for anything that is not a
 * code-drawn biped.
 */
export function lookZone(engine: Engine, v: Entity, at: Vec3 | null | undefined): LookZone | null {
  if (!at || !PEOPLE.has(v.kind)) return null;
  const fig = figureOfEntity(v);
  if (!fig || fig.rig !== 'biped') return null;
  const hip = bodyPoint(engine, v, 'hip');
  const chest = bodyPoint(engine, v, 'chest');
  if (!hip || !chest) return null;
  // which way they face: the chest stands out in front of the hips (else by their yaw: 0 faces +z)
  let fx = chest[0] - hip[0];
  let fz = chest[2] - hip[2];
  const fl = Math.hypot(fx, fz);
  if (fl > 1e-3) {
    fx /= fl;
    fz /= fl;
  } else {
    const yaw = ((v.yaw ?? 0) * Math.PI) / 180;
    fx = Math.sin(yaw);
    fz = Math.cos(yaw);
  }
  const h = renderHeight(v);
  const dy = at[1] - hip[1];
  if (dy < -0.1 * h || dy > 0.14 * h) return null;
  const back = (at[0] - hip[0]) * fx + (at[2] - hip[2]) * fz;
  return back < -0.02 ? 'butt' : null;
}

/** A point on someone's behind (for tests and the client's checks): behind their hip point, the way they face. */
export function buttPoint(engine: Engine, v: Entity): Vec3 | null {
  const hip = bodyPoint(engine, v, 'hip');
  const chest = bodyPoint(engine, v, 'chest');
  if (!hip || !chest) return null;
  const fx = chest[0] - hip[0];
  const fz = chest[2] - hip[2];
  const fl = Math.hypot(fx, fz) || 1;
  return [hip[0] - (0.12 * fx) / fl, hip[1] + 0.02, hip[2] - (0.12 * fz) / fl];
}

/**
 * The best mischief for what the player holds (`held`) and looks at (`target`, at the point `at` on it when the
 * crosshair is on it), or null when none fits. Deterministic: the same world and point give the same pick, label
 * and steps.
 *
 *  - holding an item with an entry: done to what they look at, when it is the entry's kind of victim (a thing set
 *    alight only when it burns); looking at nothing, to the nearest such within 4 m;
 *  - else, looking at an adult's behind (`lookZone`): the entries for it (the smack), always, and nowhere else;
 *  - else, looking at someone alive (a person, an animal): one of the direct entries that fit them, in turn
 *    (DIRECT_MISCHIEF: themed to what they are, else a person only when an adult). The first press is the first
 *    themed one when there is one; after that the pick is a hash of their id plus the count of mischief done to
 *    them (`state.pranked`, which the steps raise), so each press gives the next one, the same in a replay. Never
 *    what they would do as an item (universal rule 23): a creature does nothing on the player's say-so;
 *  - else, looking at a thing that works where it stands and has an entry (a car, a fountain, a toaster with its
 *    lever: engine/tool.ts `worksInPlace`): done to the nearest victim within 8 m of it. A hand tool looked at (a
 *    laptop, ash or a candle on the table) has none until it is held.
 */
export function mischiefFor(engine: Engine, held: Entity | undefined, target: Entity | undefined, at?: Vec3 | null): Mischief | null {
  const tries: Array<{ item: Entity; defs: MischiefDef[]; victim: (d: MischiefDef) => Entity | undefined }> = [];
  const ok = (d: MischiefDef, v: Entity): boolean => {
    const c = classOf(engine, v);
    return !!c && fits(d.victim, c) && (!d.ignite || canBurn(engine, v));
  };
  // a thing in no state to do what it is for (a broken camcorder, a soggy page: sim/appliances.ts) has none of its
  // own pranks
  const own = (e: Entity): MischiefDef[] => (outOfService(e, engine.props(e)) ? [] : mischiefDefsFor(e));
  if (held) {
    // a hand tool's own are all done with it in the hand (engine/tool.ts); a thing that works where it stands and
    // is carried all the same (a toaster, a dog) keeps to the ones that fit it held
    const defs = own(held).filter((d) => (d.from !== 'near' || isHandTool(engine, held)) && playerDoes(engine, d, held));
    tries.push({
      item: held,
      defs,
      victim: (d) => {
        if (target && target.id !== held.id) return ok(d, target) ? target : undefined;
        const v = nearestVictim(engine, d.victim, null, 4, held.id);
        return v && ok(d, v) ? v : undefined;
      },
    });
  }
  const looked = target && target.id !== held?.id && !target.hidden && !target.local ? target : undefined;
  if (looked) {
    // only what works where it stands: a hand tool looked at (ash, a watermelon, a candle on the table) does
    // nothing until it is picked up (universal rule 18, engine/tool.ts)
    // and nothing alive is a button's performer (universal rule 23): a creature is used only held (`playerDoes`)
    const defs = isHandTool(engine, looked) || flags(engine, looked).includes('alive') ? [] : own(looked).filter((d) => d.from !== 'held');
    tries.push({
      item: looked,
      defs,
      victim: (d) => {
        const v = nearestVictim(engine, d.victim, looked, 8, looked.id);
        return v && ok(d, v) ? v : undefined;
      },
    });
  }
  const build = (t: (typeof tries)[number], d: MischiefDef, v: Entity): Mischief => {
    const c = classOf(engine, v);
    const text = (c === 'person' ? d.labels?.person : c === 'creature' ? d.labels?.creature : undefined) ?? d.label;
    const label = fill(text, nameOf(v), nameOf(t.item));
    const st = mischiefSteps(engine, d, t.item, v);
    // and it is empty after
    if (sloshes(engine, d, t.item)) st.push({ op: 'set', id: t.item.id, state: { fill: 0 } });
    return { label, text: `i ${label.charAt(0).toLowerCase()}${label.slice(1)}`, steps: st, score: 0.6 + 0.05 * d.react.level, id: d.id, victim: v.id };
  };
  const firstOf = (t: (typeof tries)[number]): Mischief | null => {
    for (const d of t.defs) {
      // water from a vessel needs water in it (sim/liquids.ts): an empty bucket sloshes nothing
      if (sloshes(engine, d, t.item) && !hasWater(t.item)) continue;
      const v = t.victim(d);
      if (v && v.id !== t.item.id) return build(t, d, v);
    }
    return null;
  };
  // what is held comes first
  if (held && tries[0]) {
    const m = firstOf(tries[0]);
    if (m) return m;
  }
  const alive = looked ? classOf(engine, looked) : null;
  const counted = (v: Entity, m: Mischief, n: number): Mischief => ({ ...m, steps: [{ op: 'set', id: v.id, state: { [PRANKED]: n + 1 } }, ...m.steps] });
  // their behind is its own target: what is for it, and only there
  const zone = looked && alive === 'person' ? lookZone(engine, looked, at) : null;
  if (looked && zone) {
    const d = DIRECT_MISCHIEF.find((x) => x.look === zone && directFits(engine, x, looked));
    if (d) return counted(looked, directMischief(engine, d, looked), pranksOn(looked));
  }
  const asItem = looked ? tries.find((t) => t.item.id === looked.id) : undefined;
  const itemPick = asItem ? firstOf(asItem) : null;
  // looking at someone alive: the direct ones that fit them, in turn, one more each time (the counter on them);
  // those themed to what they are (a baby, a dog) come first
  if (looked && (alive === 'person' || alive === 'creature')) {
    const fit = DIRECT_MISCHIEF.filter((d) => !d.look && directFits(engine, d, looked));
    const pool = [...fit.filter((d) => d.kinds), ...fit.filter((d) => !d.kinds)];
    if (pool.length) {
      const n = pranksOn(looked);
      const themed = pool[0].kinds ? 1 : 0;
      const d = pool[themed && n === 0 ? 0 : (hashOf(looked.id) + n) % pool.length];
      return counted(looked, directMischief(engine, d, looked), n);
    }
  }
  if (itemPick) return itemPick;
  return null;
}
