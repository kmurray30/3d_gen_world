/**
 * Talking to characters (DOM-free, so the server and tests read it too): looking at a person or an animal offers
 * three short lines to say to it, and saying one is a conversation turn (the player's line, the character's answer
 * and what it does). This file holds what both sides share: who can be talked to, the request, a short memory of
 * the conversation, cleaning what the model wrote, and the templated lines shown at once when the model is slow or
 * away (the friendly one, the one asking them to do something, the silly or curious one).
 */
import { z } from 'zod';
import { CompactWorldSchema } from './schema';
import type { Kind } from './types';

/** The longest line a suggestion should be (about; a little over is kept, far over is dropped). */
export const MAX_LINE = 40;
/** How many lines of a conversation are remembered and sent with each request. */
export const MAX_HISTORY = 6;
/** How long the client waits for the model's suggestions before it shows the templated ones. */
export const SUGGEST_GRACE_MS = 1200;

const TALKERS: ReadonlySet<Kind> = new Set(['human', 'humanoid', 'animal']);

/** Whether a thing can be talked to: a creature (a person, a humanoid, an animal), not a thing. */
export function canTalk(e: { kind: Kind } | null | undefined): boolean {
  return !!e && TALKERS.has(e.kind);
}

/** One line of a conversation: the player's (`me`) or the character's (`them`). */
export interface TalkLine {
  who: 'me' | 'them';
  text: string;
}

/** A conversation with this line added, the oldest lines dropped past `max`. */
export function pushLine(history: readonly TalkLine[], line: TalkLine, max = MAX_HISTORY): TalkLine[] {
  const text = line.text.trim().slice(0, 160);
  if (!text) return [...history];
  return [...history, { who: line.who, text }].slice(-max);
}

export const TalkLineSchema = z.object({ who: z.enum(['me', 'them']), text: z.string().trim().min(1).max(160) });

/** POST /api/worlds/:slug/talk. `suggest` asks for three lines to say to `target`; `say` says `line` to it. */
export const TalkRequestSchema = z
  .object({
    mode: z.enum(['suggest', 'say']),
    /** The character's id in the world. */
    target: z.string().max(64),
    /** Its name when it has one of its own ("Rex"). */
    name: z.string().trim().max(40).optional(),
    line: z.string().trim().min(1).max(80).optional(),
    history: z.array(TalkLineSchema).max(12).default([]),
    context: CompactWorldSchema,
    contract: z.number().int().optional(),
  })
  .refine((b) => b.mode !== 'say' || !!b.line, { message: 'say needs a line' });
export type TalkRequest = z.input<typeof TalkRequestSchema>;

/** What `suggest` answers: three lines, and where they came from (`fallback`: templated, the model was not asked or
 *  did not answer). */
export interface TalkSuggestions {
  lines: string[];
  source: 'llm' | 'cache' | 'fallback';
}

/** The model's lines made safe to show: plain one-line strings, no quotes or speaker tags, none far too long, no
 *  repeats (of each other or of what was just said), at most three. */
export function cleanLines(raw: unknown, said: readonly string[] = []): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set(said.map(norm));
  const out: string[] = [];
  for (const x of list) {
    let s = typeof x === 'string' ? x : x && typeof x === 'object' && typeof (x as { text?: unknown }).text === 'string' ? (x as { text: string }).text : '';
    s = s
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(you|player|me)\s*:\s*/i, '')
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .trim();
    if (!s || s.length > MAX_LINE + 12) continue;
    const k = norm(s);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length === 3) break;
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Three lines: the model's, topped up from the templated ones where it gave fewer. */
export function fillLines(lines: readonly string[], fallback: readonly string[]): string[] {
  const out = [...lines];
  for (const f of fallback) {
    if (out.length >= 3) break;
    if (!out.some((x) => norm(x) === norm(f))) out.push(f);
  }
  return out.slice(0, 3);
}

/* ----- the templated lines ----- */

interface Pools {
  friendly: string[];
  ask: string[];
  silly: string[];
}

/** Animals people talk to in their own way. `{name}` is its name (or "boy"/"kitty"...), `{word}` what it is. */
const ANIMALS: Array<{ words: RegExp; pools: Partial<Pools> }> = [
  {
    words: /\b(dog|puppy|hound|poodle|terrier|retriever|dachshund|corgi|husky|beagle|sheepdog|pug)\b/,
    pools: { friendly: ["Who's a good boy?", 'Good dog!', 'Hey there, buddy!'], ask: ['Want to play fetch?', 'Sit!', 'Come here, boy!'], silly: ['Can you say woof?', 'Did you eat my homework?', 'Who let the dogs out?'] },
  },
  {
    words: /\b(cat|kitten|kitty|tabby|tomcat)\b/,
    pools: { friendly: ['Here, kitty kitty!', 'Nice kitty!', 'Hello, fluffball!'], ask: ['Come here, kitty!', 'Can you do a little dance?'], silly: ['Are you plotting something?', 'Do you like mice?', 'Who knocked that cup over?'] },
  },
  {
    words: /\b(horse|pony|donkey|mule|zebra|unicorn)\b/,
    pools: { friendly: ['Easy there, friend.', 'What a fine {word}!'], ask: ['Come here, {word}!', 'Can I ride you?'], silly: ['Want an apple?', 'Why the long face?'] },
  },
  {
    words: /\b(duck|chicken|hen|rooster|goose|bird|parrot|owl|pigeon|crow|swan|penguin|turkey)\b/,
    pools: { friendly: ['Hello, little {word}!', 'Nice feathers!'], ask: ['Can you flap your wings?', 'Come here, birdie!'], silly: ['Why did you cross the road?', 'Can you really fly?', 'Quack quack?'] },
  },
  {
    words: /\b(dragon|dinosaur|t-rex|lion|tiger|bear|wolf|crocodile|alligator|shark)\b/,
    pools: { friendly: ['Nice {word}... nice {word}...', 'You look friendly!'], ask: ['Can you roar for me?', 'Please sit!'], silly: ['Have you had lunch yet?', "You won't eat me, right?"] },
  },
  {
    words: /\b(snake|frog|toad|lizard|turtle|tortoise|fish|spider|bee|ant|snail)\b/,
    pools: { friendly: ['Hello, little {word}!', 'Hi there, tiny friend!'], ask: ['Can you do a trick?', 'Come over here!'], silly: ['How do you get around?', 'What do you eat?'] },
  },
];

const ANIMAL: Pools = {
  friendly: ['Hello there, {word}!', 'Hi, little {word}!', "Aren't you lovely?"],
  ask: ['Come here, {word}!', 'Can you do a trick?', 'Follow me!'],
  silly: ['What does a {word} say?', 'Do you like sandwiches?', 'Are you the boss here?'],
};

/** People by what they do: a line about their job. */
const JOBS: Array<{ words: RegExp; pools: Partial<Pools> }> = [
  { words: /\b(blacksmith|smith)\b/, pools: { friendly: ['Nice hammer!'], ask: ['Can you make me a sword?'], silly: ['What are you working on?'] } },
  { words: /\b(chef|cook|baker)\b/, pools: { friendly: ['Something smells great!'], ask: ['Can you cook me something?'], silly: ["What's the secret ingredient?"] } },
  { words: /\b(farmer|gardener)\b/, pools: { friendly: ['Your crops look great!'], ask: ['Can I help on the farm?'], silly: ['Do the cows ever talk back?'] } },
  { words: /\b(knight|soldier|guard)\b/, pools: { friendly: ['Hail, brave {word}!'], ask: ['Can you salute me?'], silly: ['Have you ever met a dragon?'] } },
  { words: /\b(wizard|witch|sorcerer|mage)\b/, pools: { friendly: ['Nice hat!'], ask: ['Can you show me some magic?'], silly: ['Can you turn me into a frog?'] } },
  { words: /\b(doctor|nurse)\b/, pools: { friendly: ['Hello, {word}!'], ask: ['Can you check my knee?'], silly: ['Is laughter really medicine?'] } },
  { words: /\b(police|officer|sheriff|detective)\b/, pools: { friendly: ['Hello, officer!'], ask: ['Can you help me?'], silly: ['Solved any mysteries today?'] } },
  { words: /\b(king|queen|prince|princess)\b/, pools: { friendly: ['Your Majesty!'], ask: ['May I bow to you?'], silly: ['Is the crown heavy?'] } },
  { words: /\b(pirate|sailor|captain)\b/, pools: { friendly: ['Ahoy there!'], ask: ['Can I join your crew?'], silly: ['Where is the treasure?'] } },
  { words: /\b(clown|jester)\b/, pools: { friendly: ['Love the shoes!'], ask: ['Tell me a joke!'], silly: ['Is that nose real?'] } },
  { words: /\b(baby|boy|girl|kid|child)\b/, pools: { friendly: ['Hi! Want to be friends?'], ask: ['Want to play tag?', 'Can you dance?'], silly: ["What's your favourite toy?"] } },
];

const PERSON: Pools = {
  friendly: ['Hi there!', 'Nice to meet you!', 'Lovely day, isn\'t it?'],
  ask: ['Can you dance for me?', 'Could you wave at me?', 'Come with me!'],
  silly: ["What's it like being a {word}?", "What's your favourite food?", 'Do you believe in dragons?'],
};

const HUMANOID: Pools = {
  friendly: ['Greetings, friend!', 'Hello there!', 'Nice to meet you!'],
  ask: ['Can you dance for me?', 'Come with me!', 'Can you wave hello?'],
  silly: ['Where do you come from?', 'Do you eat sandwiches?', 'Are you a real {word}?'],
};

function hashOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Three lines to say to a character without asking the model: the friendly one, the one asking it to do something
 * (to take what the player holds, when they hold something), the silly or curious one. Chosen from its kind and its
 * word (a dog's, a blacksmith's), turned by `turn` (how many lines have been said) so a conversation moves on;
 * the same inputs give the same lines.
 */
export function fallbackLines(who: { word: string; kind: Kind; name?: string }, opts: { held?: string; turn?: number } = {}): string[] {
  const word = who.word.toLowerCase().trim();
  const name = who.name && who.name.toLowerCase() !== word ? who.name : '';
  const base = who.kind === 'animal' ? ANIMAL : who.kind === 'humanoid' ? HUMANOID : PERSON;
  const special = (who.kind === 'animal' ? ANIMALS : JOBS).find((x) => x.words.test(word))?.pools ?? {};
  const turn = opts.turn ?? 0;
  const seed = hashOf(word) + turn;
  const fill = (t: string) => t.replace(/\{word\}/g, word).replace(/\{name\}/g, name || word);
  const pick = (slot: keyof Pools, i: number): string => {
    const pool = [...(special[slot] ?? []), ...base[slot]].map(fill).filter((s) => s.length <= MAX_LINE);
    return pool[(seed + i) % pool.length] ?? base[slot][0];
  };
  const friendly = name && turn === 0 ? `Hello, ${name}!` : pick('friendly', 0);
  const held = opts.held?.toLowerCase().trim();
  const askHeld = held ? `Want my ${held}?` : '';
  const ask = askHeld && askHeld.length <= MAX_LINE && turn % 2 === 0 ? askHeld : pick('ask', 1);
  return [friendly, ask, pick('silly', 2)];
}

/** The client's cache key for a character's suggestions: who it is, how it looks, what the player holds and where
 *  the conversation is (not where anyone stands, so looking away and back asks nothing again). */
export function suggestKey(e: { id: string; word: string; label?: string; state?: Record<string, unknown> }, held: string | undefined, history: readonly TalkLine[]): string {
  const last = history[history.length - 1];
  return [e.id, e.word, e.label ?? '', typeof e.state?.expression === 'string' ? e.state.expression : '', held ?? '', history.length, last ? `${last.who}:${last.text}` : ''].join('|');
}
